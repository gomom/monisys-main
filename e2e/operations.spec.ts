import { test, expect, type Page } from "../playwright-fixture";

// K6 end-to-end: Report Distribution and System Status against a running console + API.
// Credentials only from the environment (an admin account):
//   E2E_BASE_URL=... E2E_EMAIL=... E2E_PASSWORD=... npx playwright test e2e/operations.spec.ts
// The schedule this test creates is deleted again at the end; nothing is sent.
const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;

async function signIn(page: Page) {
  await page.goto("/login");
  await page.locator("#email").fill(email as string);
  await page.locator("#password").fill(password as string);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

test("operations pages require sign-in", async ({ page }) => {
  await page.goto("/admin/system-status");
  await expect(page).toHaveURL(/\/login$/);
});

test.describe("signed in", () => {
  test.skip(!email || !password, "set E2E_EMAIL and E2E_PASSWORD to run");

  test("system status shows live sections and the storage estimate", async ({ page }) => {
    const statuses: number[] = [];
    page.on("response", (r) => {
      if (/\/rest\/v1\/rpc\/(system_status|storage_estimate)/.test(r.url())) statuses.push(r.status());
    });
    await signIn(page);
    await page.goto("/admin/system-status");
    for (const title of ["Agents", "Activity processing", "Notifications", "Scheduled reports"]) {
      await expect(page.getByRole("heading", { name: title })).toBeVisible({ timeout: 15_000 });
    }
    await expect(page.getByRole("cell", { name: "activity-rollup" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "Agent events" })).toBeVisible();
    expect(statuses.length).toBeGreaterThanOrEqual(2);
    expect(statuses.every((s) => s === 200)).toBe(true);
  });

  test("report schedule: validation, create, delete", async ({ page }) => {
    const name = `e2e report ${Date.now()}`;
    await signIn(page);
    await page.goto("/admin/reports");
    await page.getByRole("button", { name: "New schedule" }).click();
    await page.getByLabel("Name").fill(name);
    await page.getByLabel(/Recipients/).fill("not-an-address");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Invalid email address: not-an-address")).toBeVisible();
    await page.getByLabel(/Recipients/).fill("e2e-reports@example.com");
    await page.getByRole("combobox", { name: "Report" }).click();
    await page.getByRole("option", { name: "Attendance" }).click();
    await page.getByRole("button", { name: "Save" }).click();
    const row = page.getByRole("row", { name: new RegExp(name) });
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row).toContainText("Attendance");
    await expect(row).toContainText("Weekly, 07:00");
    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: `Delete ${name}` }).click();
    await expect(row).toHaveCount(0, { timeout: 15_000 });
  });
});
