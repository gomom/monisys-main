import { test, expect, type Page } from "../playwright-fixture";

// K3 end-to-end: Time & Attendance and Work Schedules against a running console + API.
// Credentials only from the environment:
//   E2E_BASE_URL=... E2E_EMAIL=... E2E_PASSWORD=... npx playwright test e2e/attendance.spec.ts
// Optional: E2E_ATT_WEEK=YYYY-MM-DD (a day in a week with attendance data) and
// E2E_ATT_LATE=<expected late starts that week> to assert the computed value.
const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;

async function signIn(page: Page) {
  await page.goto("/login");
  await page.locator("#email").fill(email as string);
  await page.locator("#password").fill(password as string);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

test("attendance requires sign-in", async ({ page }) => {
  await page.goto("/attendance");
  await expect(page).toHaveURL(/\/login$/);
});

test.describe("signed in", () => {
  test.skip(!email || !password, "set E2E_EMAIL and E2E_PASSWORD to run");

  test("attendance report, timesheet and offline tabs", async ({ page }) => {
    const statuses: number[] = [];
    page.on("response", (r) => { if (r.url().includes("/rest/v1/rpc/attendance_days")) statuses.push(r.status()); });
    await signIn(page);
    await page.goto("/attendance");
    await expect(page.getByText("Working hours, late starts, early departures and absences")).toBeVisible();
    const week = process.env.E2E_ATT_WEEK;
    if (week) await page.getByLabel("Date in period").fill(week);
    const late = page.getByRole("group", { name: "Late starts" });
    await expect(late).toBeVisible({ timeout: 15_000 });
    if (process.env.E2E_ATT_LATE) await expect(late).toContainText(process.env.E2E_ATT_LATE);

    await page.getByRole("tab", { name: "Timesheet" }).click();
    await expect(page.getByRole("region", { name: "Timesheet" })).toBeVisible();

    await page.getByRole("tab", { name: "Offline activity" }).click();
    await expect(page.getByRole("region", { name: "Offline activity" })).toBeVisible();
    await page.getByRole("tab", { name: "Time off" }).click();
    await expect(page.getByRole("region", { name: "Time off" })).toBeVisible();

    expect(statuses.length).toBeGreaterThan(0);
    expect(statuses.every((s) => s === 200)).toBe(true);
  });

  test("work schedules admin page validates before saving", async ({ page }) => {
    await signIn(page);
    await page.goto("/admin/schedules");
    await expect(page.getByText("Working hours, breaks, tolerances, holidays")).toBeVisible();
    await page.getByRole("button", { name: "New schedule" }).click();
    await page.getByLabel("Name", { exact: true }).fill(`e2e ${Date.now()}`);
    await page.getByLabel("Break 1 end").fill("18:00");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(/is outside the shift/)).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    for (const tab of ["Assignments", "Calendar", "Attendance day"]) {
      await page.getByRole("tab", { name: tab }).click();
      await expect(page.getByRole("tabpanel")).toBeVisible();
    }
  });
});
