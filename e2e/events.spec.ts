import { test, expect, type Page } from "../playwright-fixture";

// K4 end-to-end: Events report and Event Rules admin against a running console + API.
// Credentials only from the environment (an admin account):
//   E2E_BASE_URL=... E2E_EMAIL=... E2E_PASSWORD=... npx playwright test e2e/events.spec.ts
// Optional: E2E_EVENTS_WEEK=YYYY-MM-DD and E2E_EVENTS_TOTAL=<expected events that week>.
const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;

async function signIn(page: Page) {
  await page.goto("/login");
  await page.locator("#email").fill(email as string);
  await page.locator("#password").fill(password as string);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

test("events require sign-in", async ({ page }) => {
  await page.goto("/events");
  await expect(page).toHaveURL(/\/login$/);
});

test.describe("signed in", () => {
  test.skip(!email || !password, "set E2E_EMAIL and E2E_PASSWORD to run");

  test("events report loads", async ({ page }) => {
    const statuses: number[] = [];
    page.on("response", (r) => { if (r.url().includes("/rest/v1/rpc/events_report")) statuses.push(r.status()); });
    await signIn(page);
    await page.goto("/events");
    if (process.env.E2E_EVENTS_WEEK) await page.getByLabel("Date in period").fill(process.env.E2E_EVENTS_WEEK);
    const kpi = page.getByRole("group", { name: "Events", exact: true });
    await expect(kpi).toBeVisible({ timeout: 15_000 });
    if (process.env.E2E_EVENTS_TOTAL) await expect(kpi).toContainText(process.env.E2E_EVENTS_TOTAL);
    await expect(page.getByRole("region", { name: "Event log" })).toBeVisible();
    expect(statuses.length).toBeGreaterThan(0);
    expect(statuses.every((s) => s === 200)).toBe(true);
  });

  test("rule dialog validates before saving; channels show email status", async ({ page }) => {
    await signIn(page);
    await page.goto("/admin/event-rules");
    await page.getByRole("button", { name: "New rule" }).click();
    await page.getByLabel("Name", { exact: true }).fill(`e2e ${Date.now()}`);
    await page.getByRole("combobox", { name: "Rule type" }).click();
    await page.getByRole("option", { name: "Restricted website visited" }).click();
    await page.getByLabel("Domain").fill("not a domain");
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText("Enter a domain such as example.com")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("tab", { name: "Notification channels" }).click();
    await expect(page.getByText(/Email is (not )?configured/)).toBeVisible({ timeout: 15_000 });
    await page.getByRole("tab", { name: "Delivery log" }).click();
    await expect(page.getByRole("tabpanel")).toBeVisible();
  });
});
