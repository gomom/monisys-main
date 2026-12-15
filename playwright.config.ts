import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 8080);
const baseURL = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL, trace: "on-first-retry" },
  // E2E_CHANNEL=chrome uses an installed Google Chrome instead of a downloaded browser.
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], channel: process.env.E2E_CHANNEL || undefined } }],
  // Skip the local dev server when pointing at a deployed environment.
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : { command: `node_modules/.bin/vite --port ${PORT} --strictPort`, url: baseURL, reuseExistingServer: !process.env.CI, timeout: 60_000 },
});
