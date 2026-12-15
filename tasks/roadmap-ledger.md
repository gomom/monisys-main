# SDD ledger — plan: tasks/roadmap-implementation.md
Spec: user roadmap prompt of 2026-11-30 (Phases 0–8). No separate spec file; rulings are judged against that prompt.
Pre-flight shared interfaces:
- Phase 2 `audit_events` / `log_audit_event()` is consumed by Phase 1 CSV export and the Phase 3 policy history. Ruling: write the audit migration first (file order 100100 before 100200).
- `app_role` new values are consumed by Phases 2 and 3 RLS. Ruling: separate enum migration (100000).

Ruling: no tests, no type-check, no build, no commits, no worktree — the user's explicit instructions ("Do not add or run tests unless asked", "Do not commit", run only checks explicitly requested) override the executing-plans skill's TDD/commit steps — cost if wrong: regressions surface only when the user runs `bun run lint/test/build` and migrations.
Ruling: migrations are not applied to the running local Docker stack — the user did not authorise changing a running system and the Windows agent reports to it — cost: schema errors surface on first apply.
Ruling: session scope = Phases 1–3 (server and console); Phases 4–8 stay open — they need OS test machines, signing certificates or new services, which cannot be verified here — cost: the roadmap is not complete; the report says so.
Ruling: privacy rules support only `exact`, `contains`, `prefix` and `domain_suffix` matching; no regular expressions — this avoids ReDoS in ingest and keeps SQL and TypeScript semantics identical — cost: admins cannot express complex patterns.
Ruling: screenshot viewing goes only through the `evidence-url` function (direct storage SELECT for browsers is removed), and the viewer role loses screenshot rows — the prompt requires server-side role and purpose checks plus auditing of every view — cost: viewer users lose a feature; documented as a compatibility change.
Ruling: retention runs as an Edge Function triggered by a system timer with `CRON_SECRET` (not pg_cron) — deleting storage objects needs the Storage API, and pg_net is unused or being removed (ADR 0015) — cost: one extra timer unit to install.
Ruling: the policy-signing key is an Ed25519 key in the functions environment (`POLICY_SIGNING_KEY`), and the public key is published by the bundle endpoint for pinning at agent build time — the key must never be in the database or shipped to agents — cost: rotation is manual.
Task Phase1: Ruling: the timeline returns `event_ts` and pages on (event_ts, id) — start_ts differs from the sort key for web_activity, so paging on it would skip or duplicate rows — cost: none.
Task Phase1: Ruling: get_activity_timeline is SECURITY DEFINER with explicit tenant, approval and license checks instead of SECURITY INVOKER — the per-row classification and duration lookups run without re-evaluating RLS — cost if wrong: an authorization bug in this function bypasses RLS; reviewed statically only.
Task Phase2: Ruling: `withSignedScreenshotUrls` and its tests are kept unchanged; the Screenshots, Sessions and Activity pages stop using it and load images on demand through `EvidenceImage` → evidence-url — browsers lost bucket access, so client-side signing would fail — cost: the Activity page no longer shows screenshot thumbnails inline.
Task Phase2: Ruling: retention-run time budget is 50 s, not 4 min — the Docker edge-runtime kills workers at 60 s — cost: large backlogs take several hourly runs.
Task Phase2: Ruling: under a `blur` screenshot policy, the server refuses screenshots not marked `redaction: "blurred"` — the server cannot blur reliably and must not store unblurred images — cost: no screenshots for that scope until agents implement blur.
Task Phase3: Ruling: the console imports supabase/functions/_shared/policy.ts directly for validation — one implementation for the UI, functions and docs; the DB CHECKs mirror it — cost: the shared module must stay free of Deno-only APIs.
Task Phase3: Ruling: agent-key lookup moved from agent-ingest into _shared/agent-auth.ts (identical logic) so policy-bundle uses the same check — cost: an ingest regression would surface only at runtime (not tested).
Final review: self-review (no subagent tool use: the Agent tool must not be used unless the user asks). Found and fixed: timeline duration bigint→integer mismatch; zero counters in skipped_by_policy.
Task Phase1: complete (no commits; tests: not run per user instruction)
Task Phase2: complete (no commits; tests: not run per user instruction)
Task Phase3: complete for server and console; agent consumption = Phase 4 (no commits; tests: not run per user instruction)
Final: minor (deferred): RLS policies call has_any_role() per row; wrap in (SELECT ...) for initplan caching on large tables.
Final: minor (deferred): ScreenshotsPage row delete leaves storage objects (pre-existing); retention cannot find orphaned files.
Final: minor (deferred): agent-ingest session idle uses data.duration while agents send idle_seconds/idle_duration (pre-existing).
Final: minor (deferred): audit_row_change and the audit_purge/retention flags can be set by any SQL session; PostgREST does not expose set_config, but direct DB users could suppress audit rows.
Verification (2026-11-30, user approved): eslint 0 errors (8 pre-existing warnings in generated UI files); tsc 0 errors; vitest 66/66; vite build OK; deno check 7/7 functions; 5 migrations applied to the spike test copy (42 total) and re-runnable in a rolled-back transaction; smoke: core 14/14, edge 9/9, roadmap 57/57; browser check of /timeline, /admin/policies, /admin/audit, /admin/evidence, /admin/activity-rules, /screenshots.
Final: fixed dlp_policies block/quarantine CHECKs passing on a missing removable_media key (NULL = pass) — test "dlp: block without removable media rejected by DB" RED→GREEN.
Final: fixed approve_dlp_policy stale-version error hanging (SQLSTATE 40001 retried by PostgREST) → PT409/HTTP 409 — test "dlp: stale version rejected (409)" RED→GREEN.
Final: fixed audit noise: every ingest wrote agent_keys.update (last_used_at) — last_used_at/last_seen excluded — verified 20 → 20 rows across an ingest run.
Final: fixed TS: AppLayout title missing on 5 new pages; retention-run SupabaseClient type; lint `any` in spike router; duplicate page headings; misleading EvidenceImage error text.
Task Verify: Ruling: verification ran on the native spike database (same schema lineage, test data), not a dump of the live Docker database — a PG15→PG16 dump/restore is task N7 — cost: data-specific migration problems on the live database are still possible.
