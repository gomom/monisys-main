# K5 Analysis pages: plan and log

**Source:** `tasks/kickidler-gap-analysis.md`, gaps G11, G12 and G13. Builds on K1–K4.

**Exit criteria (from the roadmap):** parity with the old pages, plus the new views.

## Parity map (old → new)
| Old (client-side over raw events) | New (server RPCs over rollups) |
|---|---|
| Productivity → Time distribution | Productivity Analysis → totals (productive/neutral/unproductive/undefined/idle, with change) |
| Productivity → Daily productivity trend | Productivity Analysis → timeline |
| Productivity → User breakdown (score, productive, active, idle) | Productivity Analysis → rankings (employees/departments, by metric) |
| Productivity → App usage (top apps, list) | Apps & Websites → items table, categories, filters |
| Productivity → Session utilization, Device stats | **Stay on the old page.** They are sessions/devices views, not productivity analysis; the Sessions and Devices pages exist. |
| APPs & Web Monitoring (event log of app/web events) | **Unchanged.** It is a raw event log; Apps & Websites is the analysis view. |
| (new) | Productivity heatmap (weekday × hour), most productive hour, compare up to 8 employees or departments |
| (new) | Apps & Websites: AI usage, "waiting for categorisation" queue with bulk categorise (admin), category change analysis |
| (new) | Activity History: a 24-hour lane per employee with zoom and app/site filter |

The old Productivity page stays, renamed "Productivity (classic)", until the new pages are accepted.

## Rulings
| Topic | Ruling | Cost if wrong |
|---|---|---|
| One segment source | The segment logic in `rollup_device_range` (which turns agent events into active/idle stretches) becomes a shared function `device_segments()`. The rollup and Activity History both use it, so lanes and totals can never disagree. Guarded by re-running the K1–K4 suites. | Regression risk in the rollup; covered by tests |
| Categorising from the queue | "Categorise" creates or updates a classification rule (exact app, or the domain and its subdomains) at priority 50. It applies to past and future data and wins over the starter rules (1000) and default admin rules (100). Admin only. | An explicit rule per item |
| Heatmap | Local weekday × hour from hourly rollups. Value: productive share of active time. Five levels; cells under 15 active minutes are shown as "not enough data". | — |
| Compare | At most 8 employees or departments; daily productive share and active time from the daily model. | — |
| Activity History | One local calendar day per request, up to 25 employees per page. Segments are merged when consecutive with the same app/site/state; a lane shows active (coloured by rating) and idle; locked or logged out is a gap. | Very busy days are heavier; paged |

## Tasks
- [x] T1 Migration `20261201100700_k5_analysis.sql`: `device_segments`, `rollup_device_range` rewritten on it, `productivity_heatmap`, `productivity_compare`, `apps_websites`, `categorize_items`, `activity_lanes`; dashboard subjects gain neutral and idle
- [x] T2 `deploy/native/spike/89-smoke-k5.sh` + K1–K4 regression
- [x] T3 Pages: Productivity Analysis, Apps & Websites, Activity History; sidebar; classic rename
- [ ] T4 Vitest, Playwright, lint, tsc, build, browser check, docs

## Status (2026-12-01): implemented on the spike; verification incomplete (usage limit)
**Done and verified:**
- `89-smoke-k5.sh` 36/36, run twice.
- After the `device_segments` refactor, K1 69/69, K2 42/42, K3 49/49 and K4 54/54 all still pass (identical rollup results).
- Load test, typical profile (200 × 31 days):
  - apps_websites 171 ms
  - compare 589 ms
  - heatmap 1.18 s
  - dashboard 484 ms
  - attendance 1.34 s, after adding `analyze activity_bounds` to the load script; the 4.1 s seen before was missing statistics, not code.
- tsc and lint clean on the new files; Vitest all passing; build OK.

Full-repo ESLint (2026-12-01, with K6): 0 errors.

**Done in K8 (2026-12-01):**
- Browser check of the three pages: the fixture day matches; data and charts render.
- `e2e/analysis.spec.ts` 4/4.
- `docs/operations/analysis.md`.
- Fixed: the sidebar highlighted "Activity Timeline" on Activity History (prefix match).

## Live deployment (2026-12-01)
Deployed together with K6; see the deployment section in `tasks/k6-operations.md` (backup `~/monisys-backups/20261201-121343/`).
