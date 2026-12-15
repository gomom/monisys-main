import { test, expect, type Page } from "../playwright-fixture";

// K2 end-to-end: Workforce dashboard and Live monitoring against a running console + API.
// Needs a real account; credentials come only from the environment, never from the repository:
//   E2E_BASE_URL=http://127.0.0.1:28080 E2E_EMAIL=... E2E_PASSWORD=... npx playwright test e2e/workforce.spec.ts
// Optional: E2E_DAY=YYYY-MM-DD, a day with activity (checks the hourly chart and KPI values exist).
const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;

async function signIn(page: Page) {
  await page.goto("/login");
  await page.locator("#email").fill(email as string);
  await page.locator("#password").fill(password as string);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

test("workforce requires sign-in", async ({ page }) => {
  await page.goto("/workforce");
  await expect(page).toHaveURL(/\/login$/);
});

test.describe("signed in", () => {
  test.skip(!email || !password, "set E2E_EMAIL and E2E_PASSWORD to run");

  test("workforce dashboard loads, switches period and shows KPIs or an empty state", async ({ page }) => {
    const rpc: number[] = [];
    page.on("response", (r) => { if (r.url().includes("/rest/v1/rpc/dashboard_summary")) rpc.push(r.status()); });
    await signIn(page);
    await page.goto("/workforce");
    await expect(page.getByText("Productivity, time and attendance across your teams")).toBeVisible();
    await expect(page.getByText(/^Times in /)).toBeVisible();

    await page.getByRole("radio", { name: "Day" }).click();
    const day = process.env.E2E_DAY;
    if (day) await page.getByLabel("Date in period").fill(day);
    const kpi = page.getByRole("group", { name: "Active time" });
    const empty = page.getByText("No activity recorded in this period");
    await expect(kpi.or(empty)).toBeVisible({ timeout: 15_000 });
    if (day) {
      await expect(kpi).toBeVisible();
      await expect(page.getByRole("region", { name: "Activity over time" })).toContainText("By hour");
      await expect(page.getByRole("region", { name: "Rankings" })).toBeVisible();
    }

    await page.getByRole("radio", { name: "Month" }).click();
    await expect(kpi.or(empty)).toBeVisible({ timeout: 15_000 });
    expect(rpc.length).toBeGreaterThan(0);
    expect(rpc.every((s) => s === 200)).toBe(true);
  });

  test("home page is the dashboard with all sections (or the empty state)", async ({ page }) => {
    await signIn(page);
    await page.goto("/");
    await expect(page.getByText("Productivity, time and attendance across your teams")).toBeVisible({ timeout: 15_000 });
    const kpi = page.getByRole("group", { name: "Active time" });
    const empty = page.getByText("No activity recorded in this period");
    await expect(kpi.or(empty)).toBeVisible({ timeout: 15_000 });
    if (await kpi.isVisible()) {
      for (const r of ["Activity over time", "Attendance", "AI tools", "Rankings", "Top events", "Categories", "Most used apps and websites", "Needs attention"]) {
        await expect(page.getByRole("region", { name: r, exact: true })).toBeVisible();
      }
      await expect(page.getByRole("group", { name: "Online now" })).toBeVisible();
      await page.getByRole("button", { name: "Employees" }).click();
      await expect(page.getByRole("button", { name: "Employees" })).toHaveAttribute("aria-pressed", "true");
    }
    await page.goto("/overview");
    await expect(page.getByText("Devices, alerts and the live activity feed")).toBeVisible();
  });

  test("an empty period offers the latest activity", async ({ page }) => {
    await signIn(page);
    await page.goto("/");
    const date = page.getByLabel("Date in period");
    await expect(date).toBeVisible({ timeout: 15_000 });
    await date.fill("2031-03-12"); // a week that has no data
    await expect(page.getByText("No activity recorded in this period")).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: "Show latest activity" }).click();
    await expect(page.getByRole("group", { name: "Active time" }).or(page.getByText("No activity in the last 12 months"))).toBeVisible({ timeout: 15_000 });
    if (await page.getByRole("group", { name: "Active time" }).isVisible()) await expect(date).not.toHaveValue("2031-03-12");
  });

  test("live monitoring loads and polls", async ({ page }) => {
    const calls: number[] = [];
    page.on("response", (r) => { if (r.url().includes("/rest/v1/rpc/live_status")) calls.push(r.status()); });
    await signIn(page);
    await page.goto("/live");
    await expect(page.getByText("Who is working now, and in which app or site")).toBeVisible();
    await expect(page.getByText("Active now")).toBeVisible();
    await expect(page.getByText(/^Updated /)).toBeVisible({ timeout: 15_000 });
    // The page refreshes itself every 15 seconds.
    await expect.poll(() => calls.length, { timeout: 25_000 }).toBeGreaterThanOrEqual(2);
    expect(calls.every((s) => s === 200)).toBe(true);
  });
});
