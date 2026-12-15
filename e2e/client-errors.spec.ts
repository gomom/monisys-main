import { test, expect, type Page } from "../playwright-fixture";

// Phase 4 end-to-end: errors in the web console reach System Status → Logs with the page and the
// user (tasks/system-status-logs.md, 2.7). Credentials only from the environment:
//   E2E_BASE_URL=...  E2E_EMAIL / E2E_PASSWORD (an admin; reads the logs it writes)
// The test crashes its own tab via the crash check in src/components/ErrorBoundary.tsx and fakes
// one 503 answer in the browser; nothing on the server is broken.
const email = process.env.E2E_EMAIL;
const password = process.env.E2E_PASSWORD;

async function signIn(page: Page) {
  await page.goto("/login");
  await page.locator("#email").fill(email as string);
  await page.locator("#password").fill(password as string);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

/** Letters the server's repeat merging does not ignore (it drops digits and hex runs). */
const token = () => Array.from({ length: 12 }, () => "ghjkmnpqrstvwxyz"[Math.floor(Math.random() * 16)]).join("");

/** The signed-in session's API base and headers, from the console's own requests (never printed). */
async function session(page: Page) {
  const req = page.waitForRequest((r) => r.url().includes("/rest/v1/") && !!r.headers()["authorization"]);
  await page.goto("/admin/system-status?view=logs");
  const r = await req;
  const h = r.headers();
  const jwt = (h["authorization"] ?? "").replace(/^Bearer\s+/i, "");
  const sub = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8")).sub as string;
  return { base: new URL(r.url()).origin, headers: { apikey: h["apikey"], authorization: h["authorization"], "content-type": "application/json" }, userId: sub };
}

type Row = { module: string; event: string | null; message: string; actor_id: string | null; source: string; correlation_id: string | null; context: Record<string, unknown> };

test.describe("web console errors", () => {
  test.skip(!email || !password, "set E2E_EMAIL and E2E_PASSWORD to run");

  test("a page crash shows a way out and appears in Logs with page and user", async ({ page, request }) => {
    await signIn(page);
    const s = await session(page);
    const t = token();

    await page.evaluate((v) => sessionStorage.setItem("monisys:crash-test", v), t);
    await page.goto("/reports");
    await expect(page.getByRole("alert")).toContainText("This page ran into a problem", { timeout: 15_000 });
    const ref = (await page.getByTestId("error-reference").textContent())?.trim() ?? "";
    expect(ref).toMatch(/^[0-9a-f-]{36}$/);

    // Reload recovers (the crash check fires once).
    await page.getByRole("button", { name: "Reload" }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);

    // The entry, found by the reference the user would read out.
    let row: Row | undefined;
    await expect.poll(async () => {
      const res = await request.post(`${s.base}/rest/v1/rpc/system_logs_query`, {
        headers: s.headers,
        data: { _from: new Date(Date.now() - 10 * 60_000).toISOString(), _to: new Date(Date.now() + 60_000).toISOString(), _correlation_id: ref },
      });
      row = ((await res.json()) as { rows: Row[] }).rows[0];
      return row?.message ?? "";
    }, { timeout: 15_000 }).toContain(t);
    expect(row).toMatchObject({ source: "web", module: "web.reports", event: "web.crash", actor_id: s.userId, correlation_id: ref });
    expect(row?.context.route).toBe("/reports");

    // And in the Logs view, with the user and page in the details.
    await page.goto(`/admin/system-status?view=logs&range=15m&sev=all&cid=${ref}`);
    await page.getByText(new RegExp(`Crash test requested in this tab \\(${t}\\)`)).first().click();
    await expect(page.getByText("User", { exact: true })).toBeVisible();
    await expect(page.getByText("Page", { exact: true })).toBeVisible();
  });

  test("a failed API call and an unhandled rejection are reported", async ({ page, request }) => {
    await signIn(page);
    const s = await session(page);
    const t = token();
    const API_MSG = "API POST /rest/v1/rpc/system_status failed: HTTP 503";
    // Repeats within 60 s merge into one entry (repeat_count), so count occurrences, not rows.
    const counts = async () => {
      const res = await request.post(`${s.base}/rest/v1/rpc/system_logs_query`, {
        headers: s.headers,
        data: { _from: new Date(Date.now() - 5 * 60_000).toISOString(), _to: new Date(Date.now() + 60_000).toISOString(), _sources: ["web"], _limit: 500 },
      });
      const rows = ((await res.json()) as { rows: (Row & { repeat_count: number })[] }).rows.filter((r) => r.actor_id === s.userId);
      return {
        api: rows.filter((r) => r.event === "web.api_error" && r.message === API_MSG).reduce((a, r) => a + r.repeat_count, 0),
        rejection: rows.some((r) => r.event === "web.unhandled_rejection" && r.message.includes(t)),
      };
    };
    const before = (await counts()).api;

    // One fake 503 for the overview's status call, in this browser only.
    await page.route("**/rest/v1/rpc/system_status*", (route) => route.fulfill({ status: 503, body: "{}" }), { times: 1 });
    await page.goto("/admin/system-status");
    await page.evaluate((v) => { void Promise.reject(new Error(`e2e rejection ${v}`)); }, t);

    await expect.poll(counts, { timeout: 15_000 }).toEqual({ api: before + 1, rejection: true });
  });
});
