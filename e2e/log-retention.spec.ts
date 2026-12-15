import { test, expect, type Page } from "../playwright-fixture";

// Phase 5 end-to-end: system log retention in Screenshots & retention (tasks/system-status-logs.md).
// Credentials only from the environment: E2E_BASE_URL, E2E_COMPANY_ADMIN_EMAIL / _PASSWORD (an
// admin of one company). The test changes that company's "System logs: warnings" period and
// removes the setting again at the end (back to the default).
const email = process.env.E2E_COMPANY_ADMIN_EMAIL;
const password = process.env.E2E_COMPANY_ADMIN_PASSWORD;

async function signIn(page: Page) {
  await page.goto("/login");
  await page.locator("#email").fill(email as string);
  await page.locator("#password").fill(password as string);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

test.describe("system log retention", () => {
  test.skip(!email || !password, "set E2E_COMPANY_ADMIN_EMAIL and E2E_COMPANY_ADMIN_PASSWORD to run");

  test("limits are enforced, shortening asks for a reason, and the setting is stored", async ({ page, request }) => {
    await signIn(page);
    const apiReq = page.waitForRequest((r) => r.url().includes("/rest/v1/retention_policies") && !!r.headers()["authorization"]);
    await page.goto("/admin/evidence");
    const r = await apiReq;
    const base = new URL(r.url()).origin;
    const headers = { apikey: r.headers()["apikey"], authorization: r.headers()["authorization"] };

    const debug = page.getByLabel("System logs: debug (max 30)");
    const warn = page.getByLabel("System logs: warnings (max 90)");
    await expect(warn).toHaveAttribute("placeholder", "30 days (default)");

    // Over the limit: refused before anything is sent.
    await debug.fill("31");
    await page.getByRole("button", { name: "Save retention" }).click();
    await expect(page.getByText("System logs: debug (max 30): 1-30 days")).toBeVisible();
    await debug.fill("");

    // Shorter than the default: needs a reason.
    await warn.fill("10");
    await page.getByRole("button", { name: "Save retention" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("System logs: warnings (max 90): 30 → 10 days");
    await expect(dialog).toContainText("deleted within the hour");
    await dialog.getByRole("textbox").fill("e2e check of log retention");
    await dialog.getByRole("button", { name: "Shorten and delete" }).click();
    await expect(page.getByText("Retention saved")).toBeVisible();
    await expect(warn).toHaveAttribute("placeholder", "10 days");

    const read = async () => {
      const res = await request.get(`${base}/rest/v1/retention_policies?select=retention_days&data_type=eq.logs_warn`, { headers });
      return (await res.json()) as { retention_days: number }[];
    };
    expect(await read()).toEqual([{ retention_days: 10 }]);

    // Clean up: removing the row goes back to the (longer) default and needs no reason.
    const del = await request.delete(`${base}/rest/v1/retention_policies?data_type=eq.logs_warn`, { headers });
    expect(del.ok()).toBe(true);
    expect(await read()).toEqual([]);
  });
});
