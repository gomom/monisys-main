import { test, expect, type Page } from "../playwright-fixture";

// Most servers are opened at http://<their IP>, where browsers remove crypto.subtle and navigator.clipboard.
// http://localhost keeps both, so these tests reach the same local stack under another name.
const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;
const base = new URL(process.env.E2E_BASE_URL ?? "http://localhost:8080");
const local = ["127.0.0.1", "localhost"].includes(base.hostname) && base.protocol === "http:";
const HOST = "monisys.test";

test.use({
  baseURL: local ? `http://${HOST}:${base.port || 80}` : base.origin,
  launchOptions: { args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`] },
});

/** What a paste gives after a copy (reading the clipboard from a script is not possible on http://). */
async function pasted(page: Page): Promise<string> {
  await page.evaluate(() => {
    const t = document.createElement("textarea");
    t.id = "paste-here";
    document.body.appendChild(t);
    t.focus();
  });
  await page.keyboard.press("ControlOrMeta+v");
  const value = await page.locator("#paste-here").inputValue();
  await page.evaluate(() => document.getElementById("paste-here")?.remove());
  return value;
}

test.describe("console on plain http", () => {
  test.skip(!email || !password || !local, "set E2E_EMAIL, E2E_PASSWORD and a local http E2E_BASE_URL to run");

  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    expect(await page.evaluate(() => [isSecureContext, typeof crypto.subtle, typeof navigator.clipboard])).toEqual([false, "undefined", "undefined"]);
    await page.locator("#email").fill(email as string);
    await page.locator("#password").fill(password as string);
    await page.getByRole("button", { name: /sign in/i }).click();
    await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
  });

  test("an agent key is created, copied and accepted by the server", async ({ page, request }) => {
    await page.goto("/admin/api-docs");
    const name = `E2E key ${Date.now()}`;
    await page.getByPlaceholder(/Key name/).fill(name);
    await page.getByRole("button", { name: "Create" }).click();
    const shown = page.locator("code", { hasText: /^msk_/ });
    await expect(shown).toBeVisible({ timeout: 15_000 });
    const key = (await shown.innerText()).trim();

    await page.locator("code:text-matches('^msk_') + button").click();
    await expect(page.getByText("Key copied")).toBeVisible();
    expect(await pasted(page)).toBe(key);

    // Authenticated, then refused for its empty body: proves the stored hash without registering a device.
    const ingest = (k: string) => request.post(`${base.origin}/functions/v1/agent-ingest`, { headers: { "x-api-key": k }, data: {} });
    expect((await ingest(key)).status()).toBe(400);
    expect((await ingest(`${key}x`)).status()).toBe(401);

    const row = page.locator("div.justify-between", { hasText: name }).last();
    await row.getByRole("button", { name: "Revoke" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Revoke" }).click();
    await expect(row).toContainText("Revoked", { timeout: 15_000 });
  });

  test("a license key is issued and copied from its dialog", async ({ page }) => {
    await page.goto("/admin/licenses");
    await page.getByRole("button", { name: "Issue key" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Issue key" }).click();
    await expect(dialog.getByText("Key issued")).toBeVisible({ timeout: 15_000 });
    const key = (await dialog.locator("code").innerText()).trim();
    await dialog.locator("code + button").click();
    await expect(dialog.locator("code + button svg.text-success")).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();
    expect(await pasted(page)).toBe(key);

    const row = page.getByRole("row", { name: new RegExp(key.slice(0, 5)) }).first();
    await row.getByRole("button", { name: "Revoke" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Revoke" }).click();
    await expect(row).toContainText(/revoked/i, { timeout: 15_000 });
  });
});
