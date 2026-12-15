import { test, expect, type Page } from "../playwright-fixture";

// K5 end-to-end: Productivity Analysis, Apps & Websites and Activity History against a running
// console + API, as a staff account. Credentials only from the environment:
//   E2E_BASE_URL=... E2E_EMAIL=... E2E_PASSWORD=... npx playwright test e2e/analysis.spec.ts
// Optional fixture checks: E2E_ANALYSIS_DAY=YYYY-MM-DD, E2E_ANALYSIS_EMPLOYEE=<name>,
// E2E_ANALYSIS_ACTIVE=<expected active text in that employee's lane, e.g. "1h 4m">.
const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;

async function signIn(page: Page) {
  await page.goto("/login");
  await page.locator("#email").fill(email as string);
  await page.locator("#password").fill(password as string);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

/** Collects the HTTP status of every call to the given RPCs. */
function watch(page: Page, names: string[]) {
  const seen: { name: string; status: number }[] = [];
  page.on("response", (r) => {
    const m = /\/rest\/v1\/rpc\/([a-z_]+)/.exec(r.url());
    if (m && names.includes(m[1])) seen.push({ name: m[1], status: r.status() });
  });
  return seen;
}

test("analysis pages require sign-in", async ({ page }) => {
  for (const path of ["/productivity-analysis", "/apps-websites", "/activity-history"]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
  }
});

test.describe("signed in", () => {
  test.skip(!email || !password, "set E2E_EMAIL and E2E_PASSWORD to run");

  test("productivity analysis: totals, heatmap, rankings", async ({ page }) => {
    const calls = watch(page, ["dashboard_summary", "productivity_heatmap"]);
    await signIn(page);
    await page.goto("/productivity-analysis");
    // Either the analysis, or the explicit empty state on a deployment without activity yet.
    const productive = page.getByRole("group", { name: "Productive", exact: true });
    const empty = page.getByText("No activity recorded in this period.");
    await expect(productive.or(empty)).toBeVisible({ timeout: 15_000 });
    if (await productive.isVisible()) {
      for (const k of ["Neutral", "Unproductive", "Not rated", "Idle"]) {
        await expect(page.getByRole("group", { name: k, exact: true })).toBeVisible();
      }
      for (const r of ["Activity over time", "Productivity heatmap", "Rankings", "Compare"]) {
        await expect(page.getByRole("region", { name: r })).toBeVisible();
      }
    }
    await expect.poll(() => calls.some((c) => c.name === "dashboard_summary")).toBe(true);
    expect(calls.every((c) => c.status === 200)).toBe(true);
  });

  test("apps & websites: items, filters, categorisation queue", async ({ page }) => {
    const calls = watch(page, ["apps_websites", "uncategorized_items"]);
    await signIn(page);
    await page.goto("/apps-websites");
    await expect(page.getByRole("group", { name: "AI tools" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("region", { name: "Categories" })).toBeVisible();
    await page.getByLabel("Search apps and websites").fill("zzzz-no-such-app");
    await expect(page.getByText("Nothing matches.")).toBeVisible();
    await expect.poll(() => calls.some((c) => c.name === "apps_websites")).toBe(true);
    expect(calls.every((c) => c.status === 200)).toBe(true);
  });

  test("activity history: lanes for a day", async ({ page }) => {
    const calls = watch(page, ["activity_lanes"]);
    await signIn(page);
    await page.goto("/activity-history");
    if (process.env.E2E_ANALYSIS_DAY) await page.getByLabel("Day", { exact: true }).fill(process.env.E2E_ANALYSIS_DAY);
    await expect(page.getByRole("region", { name: /^Activity on / })).toBeVisible({ timeout: 15_000 });
    if (process.env.E2E_ANALYSIS_EMPLOYEE) {
      const lane = page.getByRole("img", { name: new RegExp(`^${process.env.E2E_ANALYSIS_EMPLOYEE}:`) });
      await expect(lane).toBeVisible({ timeout: 15_000 });
      if (process.env.E2E_ANALYSIS_ACTIVE) await expect(lane).toHaveAttribute("aria-label", new RegExp(`${process.env.E2E_ANALYSIS_ACTIVE} active`));
    }
    await expect.poll(() => calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.status === 200)).toBe(true);
  });
});
