import { test, expect, type Page } from "../playwright-fixture";

// K7 end-to-end: an employee account (Employee role, linked to an employee record) sees only
// My activity. Credentials only from the environment:
//   E2E_BASE_URL=... E2E_EMPLOYEE_EMAIL=... E2E_EMPLOYEE_PASSWORD=... npx playwright test e2e/self-monitoring.spec.ts
// Optional: E2E_EMPLOYEE_DAY=YYYY-MM-DD and E2E_EMPLOYEE_ACTIVE=<expected "Active" text, e.g. "1h 4m">.
const email = process.env.E2E_EMPLOYEE_EMAIL;
const password = process.env.E2E_EMPLOYEE_PASSWORD;

async function signIn(page: Page) {
  await page.goto("/login");
  await page.locator("#email").fill(email as string);
  await page.locator("#password").fill(password as string);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

test("my activity requires sign-in", async ({ page }) => {
  await page.goto("/me");
  await expect(page).toHaveURL(/\/login$/);
});

test.describe("employee account", () => {
  test.skip(!email || !password, "set E2E_EMPLOYEE_EMAIL and E2E_EMPLOYEE_PASSWORD to run");

  test("lands on My activity and cannot open staff pages", async ({ page }) => {
    await signIn(page);
    await expect(page).toHaveURL(/\/me$/);
    const nav = page.getByRole("navigation").or(page.locator("[data-sidebar='content']")).first();
    await expect(nav.getByRole("link", { name: "My activity" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Dashboard" })).toHaveCount(0);
    for (const path of ["/", "/events", "/attendance", "/admin", "/screenshots"]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/me$/);
    }
  });

  test("own day loads; raw tables come back empty", async ({ page }) => {
    const rpc: number[] = [];
    const raw: unknown[][] = [];
    page.on("response", async (r) => {
      if (r.url().includes("/rest/v1/rpc/my_day")) rpc.push(r.status());
      if (/\/rest\/v1\/(devices|alerts)\?/.test(r.url()) && r.request().method() === "GET") raw.push(await r.json().catch(() => ["unreadable"]));
    });
    await signIn(page);
    if (process.env.E2E_EMPLOYEE_DAY) await page.getByLabel("Show day").fill(process.env.E2E_EMPLOYEE_DAY);
    const active = page.getByRole("group", { name: "Active" });
    await expect(active).toBeVisible({ timeout: 15_000 });
    if (process.env.E2E_EMPLOYEE_ACTIVE) await expect(active).toContainText(process.env.E2E_EMPLOYEE_ACTIVE);
    await expect(page.getByRole("img", { name: /Activity map/ })).toBeVisible();
    expect(rpc.length).toBeGreaterThan(0);
    expect(rpc.every((s) => s === 200)).toBe(true);
    expect(raw.length).toBeGreaterThan(0);
    expect(raw.every((rows) => Array.isArray(rows) && rows.length === 0)).toBe(true);
  });

  test("offline request form validates", async ({ page }) => {
    await signIn(page);
    await page.getByRole("tab", { name: "Offline time" }).click();
    await page.getByLabel("What was done").fill("x");
    await page.getByRole("button", { name: "Request", exact: true }).click();
    await expect(page.getByText("Describe the work (at least 3 characters)")).toBeVisible();
  });
});
