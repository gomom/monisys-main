import { test, expect, type Page } from "../playwright-fixture";

// Settings home (docs/ideas/settings-redesign.md, Phase 1), as an admin. Credentials only from the
// environment: E2E_BASE_URL=... E2E_EMAIL=... E2E_PASSWORD=... npx playwright test e2e/settings.spec.ts
const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;

async function signIn(page: Page) {
  await page.goto("/login");
  await page.locator("#email").fill(email as string);
  await page.locator("#password").fill(password as string);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

test.describe("settings home", () => {
  test.skip(!email || !password, "set E2E_EMAIL and E2E_PASSWORD to run");

  test("eleven task cards in three groups, each with a live status", async ({ page }) => {
    const status: number[] = [];
    page.on("response", (r) => { if (r.url().includes("/rest/v1/rpc/settings_overview")) status.push(r.status()); });
    await signIn(page);
    await page.goto("/admin");
    for (const g of ["People & time", "Monitoring", "System"]) await expect(page.getByRole("heading", { name: g })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("article")).toHaveCount(11);
    await expect(page.getByText("Loading status…")).toHaveCount(0, { timeout: 15_000 });
    expect(status.length).toBeGreaterThan(0);
    expect(status.every((s) => s === 200)).toBe(true);
  });

  test("search finds a setting and Enter opens it, with breadcrumb", async ({ page }) => {
    await signIn(page);
    await page.goto("/admin");
    await page.getByLabel("Search settings").fill("smtp");
    await expect(page.getByRole("region", { name: "Search results" })).toContainText("Outgoing email (SMTP)");
    await page.getByLabel("Search settings").press("Enter");
    await expect(page).toHaveURL(/\/admin\/mail-server$/);
    await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText("Settings");
    await expect(page.getByRole("region", { name: "Status" })).toBeVisible();
  });

  test("a card's pages appear as tabs on each of them", async ({ page }) => {
    await signIn(page);
    await page.goto("/admin/invitations");
    const tabs = page.getByRole("navigation", { name: "Users & access pages" });
    await expect(tabs.getByRole("link")).toHaveText(["Users", "Invitations", "Role assignments"]);
    await expect(tabs.getByRole("link", { name: "Invitations" })).toHaveAttribute("aria-current", "page");
  });

  test("server address page shows addresses and builds the commands", async ({ page }) => {
    const info: number[] = [];
    page.on("response", (r) => { if (r.url().includes("/functions/v1/server-info")) info.push(r.status()); });
    await signIn(page);
    await page.goto("/admin");
    await page.getByLabel("Search settings").fill("server address");
    await page.getByLabel("Search settings").press("Enter");
    await expect(page).toHaveURL(/\/admin\/server-address$/);
    await expect(page.getByRole("region", { name: "Addresses" })).toContainText("API_EXTERNAL_URL", { timeout: 15_000 });
    await expect(page.getByRole("region", { name: "Where agents send their data" })).toBeVisible();
    await expect.poll(() => info.length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(info.every((s) => s === 200)).toBe(true);
    const name = page.getByLabel("Stable name or reserved IP");
    await name.fill("bad name!");
    await expect(page.getByText(/letters, digits, dots and dashes only/)).toBeVisible();
    await name.fill("monisys-e2e.local");
    const stable = page.getByRole("region", { name: "Make the address stable" });
    await expect(stable).toContainText("set-address.sh --site http://monisys-e2e.local");
    await expect(stable).toContainText("--server-url http://monisys-e2e.local");
  });

  test("retired pages forward to the real ones", async ({ page }) => {
    await signIn(page);
    await page.goto("/settings");
    await expect(page).toHaveURL(/\/admin$/);
    await page.goto("/admin/alert-rules");
    await expect(page).toHaveURL(/\/admin\/event-rules$/);
  });
});
