import { test, expect, type Page } from "../playwright-fixture";

// Settings Phase 2: a high-risk change asks for a reason, and the reason appears under the card's
// recent changes. As an admin: E2E_BASE_URL=... E2E_EMAIL=... E2E_PASSWORD=...
// Creates and deletes one temporary employee.
const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;

async function signIn(page: Page) {
  await page.goto("/login");
  await page.locator("#email").fill(email as string);
  await page.locator("#password").fill(password as string);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

test.describe("safe changes", () => {
  test.skip(!email || !password, "set E2E_EMAIL and E2E_PASSWORD to run");

  test("deleting an employee needs a reason, which shows in recent changes", async ({ page }) => {
    const name = `e2e temp ${Date.now()}`;
    const reason = `e2e cleanup ${Date.now()}`;
    await signIn(page);
    await page.goto("/admin/organization");
    await page.getByPlaceholder("Full name").fill(name);
    await page.getByRole("button", { name: "Add employee" }).click();
    const row = page.getByRole("row", { name: new RegExp(name) });
    await expect(row).toBeVisible({ timeout: 15_000 });

    await row.getByRole("button", { name: "Delete employee" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(`Delete ${name}?`);
    await expect(dialog).toContainText("shows as unassigned");
    const confirm = dialog.getByRole("button", { name: "Delete employee" });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel(/Reason/).fill("no");
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel(/Reason/).fill(reason);
    await confirm.click();
    await expect(row).toHaveCount(0, { timeout: 15_000 });

    await page.goto("/admin");
    const card = page.locator("article", { hasText: "Organization" });
    await expect(card).toContainText("Recent changes", { timeout: 15_000 });
    await expect(card).toContainText("Employee removed");
    await expect(card).toContainText(reason);
  });

  test("cancelling leaves everything as it was", async ({ page }) => {
    await signIn(page);
    await page.goto("/admin/organization");
    const firstDelete = page.getByRole("button", { name: "Delete employee" }).first();
    await expect(firstDelete).toBeVisible({ timeout: 15_000 });
    const before = await page.getByRole("button", { name: "Delete employee" }).count();
    await firstDelete.click();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete employee" })).toHaveCount(before);
  });
});
