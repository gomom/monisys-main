import { test, expect } from "../playwright-fixture";

test("unauthenticated visit to a protected route redirects to login", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.locator('input[type="email"]')).toBeVisible();
});

test("unknown route renders the not-found page", async ({ page }) => {
  await page.goto("/definitely-not-a-route");
  await expect(page.getByText(/404|not found/i).first()).toBeVisible();
});
