import { test, expect, type Page } from "../playwright-fixture";

// Multi-company and device subscriptions, as the platform operator (E2E_EMAIL / E2E_PASSWORD): create a
// company and its first administrator, set its device limit, then sign in as that administrator and see
// only the new company. Creates a company that the console cannot delete: test stacks only.
const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;

async function signIn(page: Page, user: string, pass: string) {
  await page.goto("/login");
  await page.locator("#email").fill(user);
  await page.locator("#password").fill(pass);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

test.describe("companies and device subscriptions", () => {
  test.skip(!email || !password, "set E2E_EMAIL and E2E_PASSWORD to run");

  test("operator creates a company with a device limit; its administrator sees only that company", async ({ page, browser }) => {
    const stamp = Date.now();
    const company = `E2E Co ${stamp}`;
    const admin = { email: `e2e-${stamp}@spike.local`, password: `E2e-${stamp}-pw` };

    await signIn(page, email as string, password as string);
    await page.goto("/admin/companies");
    const create = page.getByRole("button", { name: "Create company" });
    await expect(create).toBeDisabled();
    await page.getByLabel("New company name").fill(company);
    await create.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(`For ${company}.`, { timeout: 15_000 });
    const add = dialog.getByRole("button", { name: "Create administrator" });
    await dialog.getByLabel("Email").fill(admin.email);
    await dialog.getByLabel(/Password/).fill("short");
    await expect(add).toBeDisabled();
    await dialog.getByLabel(/Password/).fill(admin.password);
    await add.click();
    await expect(dialog).toBeHidden({ timeout: 20_000 });
    await expect(page.getByRole("row", { name: new RegExp(company) })).toContainText("1 / 5");

    // The same name again is refused with the server's message.
    await page.getByLabel("New company name").fill(company.toLowerCase());
    await create.click();
    await expect(page.getByText(/already exists/)).toBeVisible();

    await page.goto("/admin/licenses");
    await page.getByRole("row", { name: new RegExp(company) }).getByRole("button", { name: "Edit" }).click();
    await page.getByLabel("Max devices").fill("7");
    await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("row", { name: new RegExp(company) })).toContainText("0 / 7", { timeout: 15_000 });
    await expect(page.getByLabel("Starter")).not.toHaveValue("");

    const other = await browser.newContext();
    const theirs = await other.newPage();
    await signIn(theirs, admin.email, admin.password);
    await theirs.goto("/devices");
    await expect(theirs.getByText("of 7 devices")).toBeVisible({ timeout: 15_000 });
    await theirs.goto("/admin/licenses");
    await expect(theirs.getByText("Your license")).toBeVisible();
    await expect(theirs.getByText("All companies")).toHaveCount(0);
    await theirs.goto("/admin/companies");
    await expect(theirs.getByRole("button", { name: new RegExp(company) })).toBeVisible(); // the list
    await expect(theirs.getByText(company)).toHaveCount(2); // and the sidebar: their own branding
    await expect(theirs.getByLabel("New company name")).toHaveCount(0);
    await other.close();
  });
});
