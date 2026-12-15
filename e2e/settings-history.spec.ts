import { test, expect, type Page } from "../playwright-fixture";

// Settings Phase 4: a settings change shows in Change history with its values, and Undo (with a
// reason) reverts it. As an admin: E2E_BASE_URL=... E2E_EMAIL=... E2E_PASSWORD=...
// Adds one holiday on a random far-future date; the undo removes it again.
const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;

async function signIn(page: Page) {
  await page.goto("/login");
  await page.locator("#email").fill(email as string);
  await page.locator("#password").fill(password as string);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

test.describe("settings change history", () => {
  test.skip(!email || !password, "set E2E_EMAIL and E2E_PASSWORD to run");

  test("a holiday added by mistake is undone from the history, with a reason", async ({ page }) => {
    const stamp = Date.now();
    const name = `e2e holiday ${stamp}`;
    const day = `2099-${String(1 + (stamp % 12)).padStart(2, "0")}-${String(1 + (Math.floor(stamp / 12) % 28)).padStart(2, "0")}`;
    await signIn(page);
    await page.goto("/admin/schedules");
    await page.getByRole("tab", { name: "Calendar" }).click();
    await page.getByLabel("Date").fill(day);
    await page.getByPlaceholder("Name (optional)").fill(name);
    await page.getByRole("button", { name: "Add day" }).click();
    await expect(page.getByPlaceholder("Name (optional)")).toHaveValue("", { timeout: 15_000 }); // cleared once saved

    await page.goto("/admin");
    await page.getByRole("link", { name: "Change history" }).first().click();
    await expect(page).toHaveURL(/\/admin\/settings-history$/);
    await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText("Change history");
    const entry = page.getByRole("listitem", { name: `Holiday added: ${name}` });
    await expect(entry).toBeVisible({ timeout: 15_000 });

    await entry.getByRole("button", { name: "Undo" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(`Holiday "${name}" is removed again.`);
    const confirm = dialog.getByRole("button", { name: "Undo change" });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel(/Reason/).fill(`e2e undo ${stamp}`);
    await confirm.click();
    await expect(page.getByText("Change undone")).toBeVisible({ timeout: 15_000 });

    const undoEntry = page.getByRole("listitem", { name: `Holiday removed: ${name}` });
    await expect(undoEntry).toContainText("undo of #");
    await expect(undoEntry).toContainText(`e2e undo ${stamp}`);
    await expect(entry).toContainText("Already undone.");

    await page.getByLabel("Card").click();
    await page.getByRole("option", { name: "Work schedules" }).click();
    await expect(page).toHaveURL(/card=schedules/);
    await expect(undoEntry).toBeVisible();
  });
});
