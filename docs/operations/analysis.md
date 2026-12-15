# Analysis pages (K5)

| Page | Route | Server function | Question it answers |
|---|---|---|---|
| Productivity Analysis | `/productivity-analysis` | `dashboard_summary`, `productivity_heatmap`, `productivity_compare` | How productive teams are, when (weekday × hour heatmap, best hour), and how it changes; rankings and comparison of up to 8 employees or departments |
| Apps & Websites | `/apps-websites` | `apps_websites`, `uncategorized_items`, `categorize_items` | Which apps and sites are used, for how long, by how many people, and how they are rated; categorise unknown items |
| Activity History | `/activity-history` | `activity_lanes` | One 24-hour lane per employee, with active time coloured by rating, idle in grey, and locked or offline time as gaps |

The former "Productivity (classic)" page is the **Breakdown & export** view of Productivity Analysis (`/productivity-analysis?view=breakdown`; `/productivity` redirects there). The former "APPs & Web Monitoring" page is the **Live activity** view of Apps & Websites (`/apps-websites?view=live`; `/app-monitoring` redirects there). Apps & Websites is visible on Starter plans with only the Live activity view; Usage analysis needs Productivity Analytics.

## Where the numbers come from
- **Totals, heatmap, comparison, apps:** the hourly and daily rollups (`activity_hourly`, `activity_daily`), refreshed every 5 minutes by `activity-rollup`.
- **Activity History:** built from raw events by `device_segments()`. This is the same function the rollup uses, so lane totals always equal the rollup totals.
- **Ratings** are resolved when the page is read: a department override, else the category rating, else *undefined*. Changing a rating changes past figures too.

## Who can open them
- **Access:** admin, analyst, and managers and viewers within their department subtree. Auditors and employee-only accounts are refused by the database.
- **Categorise** (Apps & Websites → Waiting for categorisation) is admin-only. It creates or updates a classification rule at priority 50 (an exact app, or the domain with its subdomains). The rule applies to past and future data.

## Limits
- **Heatmap:** up to 93 days per request; cells under 15 active minutes show as "not enough data".
- **Compare:** up to 8 items.
- **Activity History:** one day per request; 25 employees per page; at most 2,000 segments per lane.
- **Performance:** load test at 200 employees × 31 days (`deploy/native/spike/86-load-k2.sh`): apps 171 ms, compare 589 ms, heatmap 1.18 s.

## Checks
- `deploy/native/spike/89-smoke-k5.sh`: SQL checks.
- `e2e/analysis.spec.ts`: the three pages in a browser. Optional fixture variables: `E2E_ANALYSIS_DAY`, `E2E_ANALYSIS_EMPLOYEE`, `E2E_ANALYSIS_ACTIVE`.
