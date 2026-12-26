import type { Page, Route } from "@playwright/test";
import { expect, test } from "../playwright-fixture";

// The enterprise version (src/enterprise) against a mocked API: no account, server or real data needed.
//   E2E_CHANNEL=chrome npx playwright test e2e/enterprise.spec.ts

const COMPANY = "10000000-0000-4000-8000-000000000001";
const USER = "20000000-0000-4000-8000-000000000001";
const FINANCE = "30000000-0000-4000-8000-000000000001";
const id = (prefix: string, n: number) => `${prefix}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const nowSec = () => Math.floor(Date.now() / 1000);

interface Options { roles?: string[]; failAlerts?: boolean; failResolve?: boolean; failAudit?: boolean; plan?: string; empty?: boolean; failEvents?: boolean; failReopen?: boolean }

function dashboard(from: string, to: string, empty: boolean) {
  const kpi = (f: number) => ({ active: 360_000 * f, idle: 60_000 * f, productive: 216_000 * f, neutral: 90_000 * f, unproductive: 36_000 * f, undefined: 18_000 * f, ai: 18_000 * f, people: 4 });
  const ranked = (name: string, share: number) => ({
    name, active: 90_000, productive: 90_000 * share, unproductive: 90_000 * (1 - share) * 0.5, previous_active: 80_000, previous_productive: 80_000 * 0.6, previous_unproductive: 8_000,
  });
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
  return {
    range: { from, to, previous_from: from, bucket: "day", timezone: "UTC", source: "daily" },
    kpis: empty ? { current: null, previous: null } : { current: kpi(1), previous: kpi(0.9) },
    timeline: empty ? [] : Array.from({ length: days }, (_, i) => ({
      bucket: new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10),
      productive: 30_000 + i * 1000, neutral: 12_000, unproductive: 5_000, undefined: 2_000, idle: 8_000,
    })),
    employees: empty ? [] : [
      { ...ranked("Test Person One", 0.8), employee_id: id("4", 1), department_id: FINANCE, unbound: false },
      { ...ranked("Test Person Two", 0.4), employee_id: id("4", 2), department_id: null, unbound: false },
    ],
    departments: empty ? [] : [{ ...ranked("Finance", 0.7), department_id: FINANCE }],
    categories: empty ? [] : [{ key: "office", label: "Office", rating: "productive", active: 200_000, previous_active: 1 }, { key: "video", label: "Video", rating: "unproductive", active: 36_000, previous_active: 1 }],
    apps: empty ? [] : [{ name: "excel", rating: "productive", category: "office", active: 180_000, previous_active: 150_000 }],
    websites: empty ? [] : [{ name: "chatgpt.com", rating: "neutral", category: "ai_platforms", active: 18_000, previous_active: 9_000 }],
    attention: empty ? [] : [{ metric: "productive_share", employee_id: id("4", 2), name: "Test Person Two", current: 40, previous: 60 }],
  };
}

/** Signs in through the real form; every API call is answered here and nothing leaves the browser. */
async function open(page: Page, path: string, { roles = ["admin"], failAlerts, failResolve, failAudit, plan = "enterprise", empty = false, failEvents, failReopen }: Options = {}) {
  const alerts = ["low", "critical", "medium", "high", "high"].map((severity, i) => ({
    id: id("5", i + 1), company_id: COMPANY, created_at: new Date().toISOString(), device_id: `TEST-PC-${i + 1}`, message: `Test ${severity} alert ${i + 1}`,
    resolved: i === 4, severity, ts: nowSec() - i * 3600, type: "usb", username: `user${i + 1}`,
  }));
  const devices = Array.from({ length: 3 }, (_, i) => ({
    id: id("6", i + 1), device_id: `TEST-PC-${i + 1}`, company_id: COMPANY, user_id: null, username: `user${i + 1}`, os: "Windows 11", agent_version: "4.6.0", ip_address: `10.0.0.${i + 1}`,
    status: i === 2 ? "offline" : "online", last_seen: i === 2 ? null : new Date().toISOString(), created_at: "2026-01-01T00:00:00Z", department_id: i === 0 ? FINANCE : null, policy_status: null, policy_version: null,
  }));
  const calls = { patches: [] as string[], audits: 0 };
  const user = { id: USER, aud: "authenticated", role: "authenticated", email: "tester@example.com", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" };
  const jwt = [{ alg: "HS256", typ: "JWT" }, { sub: USER, exp: nowSec() + 3600 }].map((p) => Buffer.from(JSON.stringify(p)).toString("base64url")).join(".") + ".x";

  const rpc: Record<string, (body: Record<string, string>) => unknown> = {
    get_my_license: () => [{ has_license: true, plan, status: "active", max_seats: 10, used_seats: 1, max_devices: 3, used_devices: 3, expires_at: null, trial_ends_at: null, is_valid: true, is_platform_admin: false }],
    my_profile: () => null,
    dashboard_summary: (b) => dashboard(b._from, b._to, empty),
    live_status: () => devices.map((d) => ({ device_id: d.device_id, status: d.status, last_seen: d.last_seen })),
    events_report: () => ({ total: 7, previous_total: 5, by_rule: [{ rule_id: "r1", name: "USB storage used", type: "usb", severity: "high", count: 7, previous_count: 5 }] }),
    attendance_counts: () => { const c = { workdays: 20, late: 2, early: 1, absent: 0, with_schedule: 20 }; return { current: c, previous: c }; },
  };
  const json = (route: Route, body: unknown, status = 200, headers: Record<string, string> = {}) =>
    route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*", "access-control-expose-headers": "*", date: new Date().toUTCString(), ...headers }, body: JSON.stringify(body) });

  await page.routeWebSocket(/\/realtime\/v1\//, () => {});
  await page.route(/\/(auth|rest|functions|storage)\/v1\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "OPTIONS") return json(route, {});
    if (url.pathname.endsWith("/token")) return json(route, { access_token: jwt, token_type: "bearer", expires_in: 3600, expires_at: nowSec() + 3600, refresh_token: "test", user });
    if (url.pathname.includes("/auth/")) return json(route, user);
    const fn = url.pathname.split("/rpc/")[1];
    if (fn === "log_audit_event") {
      calls.audits++;
      return failAudit ? json(route, { message: "audit refused" }, 400) : json(route, 1);
    }
    if (fn) return json(route, rpc[fn]?.(request.postDataJSON() ?? {}) ?? null);
    const single = request.headers()["accept"]?.includes("vnd.pgrst.object");
    const table = url.pathname.split("/").pop();
    if (table === "alerts") {
      if (failAlerts) return json(route, { message: "alerts refused" }, 400);
      const resolved = url.searchParams.get("resolved")?.replace("eq.", "");
      const ids = url.searchParams.get("id")?.match(/[0-9a-f-]{36}/g);
      const rows = alerts.filter((a) => (!resolved || String(a.resolved) === resolved) && (!ids || ids.includes(a.id)));
      if (request.method() === "PATCH") {
        if (failResolve) return json(route, { message: "update refused" }, 400);
        const next = (request.postDataJSON() as { resolved: boolean }).resolved;
        if (failReopen && !next) return json(route, { message: "reopen refused" }, 400);
        rows.forEach((a) => { a.resolved = next; calls.patches.push(`${a.device_id}:${next}`); });
      }
      return json(route, request.method() === "HEAD" ? [] : rows, 200, { "content-range": `0-${rows.length}/${rows.length}` });
    }
    if (table === "events" && failEvents) return json(route, { message: "events refused" }, 400);
    const tables: Record<string, unknown[]> = {
      devices, user_roles: roles.map((role) => ({ role })),
      profiles: [{ username: "tester", email: user.email, department: null, company_id: COMPANY, status: "approved" }],
      companies: [{ id: COMPANY, name: "Test company", timezone: "UTC", week_start: 1 }],
      departments: [{ id: FINANCE, name: "Finance", parent_id: null, company_id: COMPANY }],
      employees: [{ id: id("4", 1), full_name: "Test Person One", department_id: FINANCE, status: "active" }],
    };
    const rows = tables[table ?? ""] ?? [];
    return json(route, single ? rows[0] ?? null : rows);
  });

  await page.goto(path);
  await page.locator("#email").fill(user.email);
  await page.locator("#password").fill("not-a-real-password");
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto(path.replace(/[?&]ui=\w+/, ""));
  return calls;
}

const shell = '[data-ui="enterprise"]';
const nav = (page: Page) => page.getByRole("navigation", { name: "Main" });

test("the current version stays the default, and the switch goes both ways", async ({ page }) => {
  await open(page, "/devices");
  await expect(page.getByText("TEST-PC-1").first()).toBeVisible();
  await expect(page.locator(shell)).toHaveCount(0);

  await page.goto("/devices?ui=enterprise");
  await expect(page.locator(shell)).toBeVisible();
  await expect(page).toHaveURL(/\/devices$/);
  await page.reload();
  await expect(page.locator(shell)).toBeVisible();

  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Use the current version" }).click();
  await expect(page.locator(shell)).toHaveCount(0);
  await expect(page.getByText("TEST-PC-1").first()).toBeVisible();
});

test("dashboard shows figures, alerts and a table of the chart, and records exports", async ({ page }) => {
  const calls = await open(page, "/?ui=enterprise");
  await expect(page.getByRole("group", { name: "Active time" })).toContainText("100h 0m");
  await expect(page.getByRole("group", { name: "Online now" })).toContainText("2 / 3");
  for (const name of ["Activity over time", "Open alerts", "Needs attention", "Attendance", "AI tools", "Rankings", "Top events", "Categories", "Most used apps and websites"]) {
    await expect(page.getByRole("region", { name, exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "Table" }).click();
  await expect(page.getByRole("region", { name: "Activity by day table" }).getByRole("row")).toHaveCount(8);

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export" }).click();
  expect((await download).suggestedFilename()).toMatch(/^workforce-.*\.csv$/);
  expect(calls.audits).toBe(1);

  const panel = page.getByRole("region", { name: "Open alerts" });
  await expect(panel.getByRole("listitem").first()).toContainText("Critical");
  await panel.getByRole("link", { name: /critical alert/ }).click();
  await expect(page.getByRole("complementary", { name: /critical alert 2 details/ })).toBeVisible();
});

test("an export that cannot be recorded does not happen", async ({ page }) => {
  await open(page, "/?ui=enterprise", { failAudit: true });
  let downloads = 0;
  page.on("download", () => { downloads++; });
  await page.getByRole("button", { name: "Export" }).click();
  await expect(page.getByText("Export not recorded in the audit log: audit refused")).toBeVisible();
  expect(downloads).toBe(0);
});

test("a period without activity offers the latest activity", async ({ page }) => {
  await open(page, "/?ui=enterprise", { empty: true });
  await page.getByRole("button", { name: "Show latest activity" }).click();
  await expect(page.getByText("No activity in the last 12 months")).toBeVisible();
});

test("devices open from the keyboard and lead to the existing dialog", async ({ page }) => {
  await open(page, "/devices?ui=enterprise");
  await expect(page.getByText("All 3 devices of your subscription are in use.")).toBeVisible();
  await page.getByLabel("Department").selectOption({ label: "Finance" });
  await expect(page.getByRole("button", { name: /^TEST-PC/ })).toHaveCount(1);
  await page.getByRole("button", { name: "TEST-PC-1" }).focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("complementary", { name: "TEST-PC-1 details" });
  await expect(panel).toContainText("10.0.0.1");
  await expect(page).toHaveURL(/device=/);
  await panel.getByRole("button", { name: "Timeline and settings" }).click();
  await expect(page.getByRole("dialog")).toContainText("Registered");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await panel.getByRole("button", { name: "Close details" }).focus();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole("button", { name: "TEST-PC-1" })).toBeFocused();
});

test("alerts: resolve several after a confirmation, then undo", async ({ page }) => {
  const calls = await open(page, "/alerts?ui=enterprise");
  const rows = page.getByRole("region", { name: "Alerts table" }).getByRole("row");
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(1)).toContainText("Critical");
  await page.getByRole("checkbox", { name: "Select all rows" }).check();
  await page.getByRole("button", { name: "Resolve 4" }).click();
  expect(calls.patches).toEqual([]);
  await page.getByRole("alertdialog").getByRole("button", { name: "Resolve 4" }).click();
  await expect(page.getByText("No open alerts")).toBeVisible();
  expect(calls.patches).toHaveLength(4);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(rows).toHaveCount(5);
  // The alert that was already resolved is left alone.
  expect(calls.patches.some((p) => p.startsWith("TEST-PC-5"))).toBe(false);
});

test("a viewer can read alerts but not change them", async ({ page }) => {
  await open(page, "/alerts?ui=enterprise", { roles: ["viewer"] });
  await page.getByRole("button", { name: /critical alert/ }).click();
  await expect(page.getByText("Only admins and managers can resolve alerts.")).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Resolve (\d|alert)/ })).toHaveCount(0);
  await expect(nav(page).getByRole("link", { name: "Settings" })).toHaveCount(0);
});

test("a failed load says so instead of showing an empty list", async ({ page }) => {
  await open(page, "/alerts?ui=enterprise", { failAlerts: true });
  await expect(page.getByRole("alert")).toContainText("alerts refused", { timeout: 20_000 });
  await expect(page.getByText("No open alerts")).toHaveCount(0);
});

test("search opens a device, and other pages lead to the current version", async ({ page }) => {
  await open(page, "/?ui=enterprise");
  await expect(nav(page).getByRole("link", { name: "Devices" })).toBeVisible();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Search pages and devices" }).fill("user2");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("complementary", { name: "TEST-PC-2 details" })).toBeVisible();
  await nav(page).getByRole("link", { name: "Sessions" }).click();
  await expect(page).toHaveURL(/\/sessions$/);
  await expect(page.locator(shell)).toHaveCount(0);
});

test("fits a phone, with the navigation in a drawer", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "/?ui=enterprise");
  await expect(page.getByRole("group", { name: "Active time" })).toBeVisible();
  expect(await page.evaluate<number>('(() => { const m = document.querySelector("main"); return m.scrollWidth - m.clientWidth; })()')).toBe(0);
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("dialog").getByRole("link", { name: "Alerts" }).click();
  await expect(page.getByRole("heading", { name: "Alerts", level: 1 })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("silent agents are named above the figures, in both versions", async ({ page }) => {
  await open(page, "/?ui=enterprise");
  const notice = page.getByRole("status").filter({ hasText: "1 of 3 agents have not reported for over 24 hours." });
  await expect(notice).toContainText("TEST-PC-3 (never seen)");
  for (const path of ["/?ui=current", "/live", "/attendance"]) {
    await page.goto(path);
    await expect(page.locator(shell)).toHaveCount(0);
    await expect(notice).toBeVisible();
  }
});

test("the device dialog offers no remote commands", async ({ page }) => {
  await open(page, "/devices");
  await page.getByText("TEST-PC-1").first().click();
  await expect(page.getByRole("dialog").getByRole("tab", { name: "Danger Zone" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Remote Actions" })).toHaveCount(0);
});

test("current version: a failed resolve is reported, not shown as done", async ({ page }) => {
  await open(page, "/alerts", { failResolve: true });
  await page.getByRole("button", { name: "Resolve", exact: true }).first().click();
  await expect(page.getByText("The alert was not resolved: update refused")).toBeVisible();
  await expect(page.getByText("Alert resolved")).toHaveCount(0);
});

test("current version: a failed load does not say there are no alerts", async ({ page }) => {
  await open(page, "/alerts", { failAlerts: true });
  await expect(page.getByRole("alert")).toContainText("alerts refused", { timeout: 20_000 });
  await expect(page.getByText(/No alerts yet/)).toHaveCount(0);
});

test("current version: Clear all asks first, then resolves every open alert", async ({ page }) => {
  const calls = await open(page, "/devices");
  const bell = page.locator("header button").filter({ hasText: "4" });
  await bell.click();
  await page.getByRole("button", { name: "Clear all" }).click();
  const ask = page.getByRole("alertdialog");
  await expect(ask).toContainText("Resolve all 4 open alerts?");
  await ask.getByRole("button", { name: "Cancel" }).click();
  expect(calls.patches).toEqual([]);
  await bell.click();
  await page.getByRole("button", { name: "Clear all" }).click();
  await ask.getByRole("button", { name: "Resolve" }).click();
  await expect(page.getByText("4 alerts resolved")).toBeVisible();
  expect(calls.patches).toHaveLength(4);
});

test("a failed Undo is reported after leaving the alerts page", async ({ page }) => {
  await open(page, "/alerts?ui=enterprise", { failReopen: true });
  await page.getByRole("button", { name: /critical alert/ }).click();
  await page.getByRole("button", { name: "Resolve alert" }).click();
  await expect(page.getByText("1 alert resolved")).toBeVisible();
  await nav(page).getByRole("link", { name: "Devices" }).click();
  await expect(page.getByRole("heading", { name: "Devices", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("0 of 1 reopened: reopen refused")).toBeVisible();
  await expect(page).toHaveURL(/\/devices$/);
});

test("a wrong clock on this computer does not turn devices offline", async ({ page }) => {
  await page.addInitScript(() => { const real = Date.now; Date.now = () => real() + 4 * 60_000; });
  await open(page, "/devices?ui=enterprise");
  await expect(page.getByRole("button", { name: "Idle 2" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Offline 1" })).toBeVisible();
});

test("current version: failed live activity is reported, without made-up counts", async ({ page }) => {
  await open(page, "/sessions", { failEvents: true });
  const notice = page.getByRole("status").filter({ hasText: "Live activity could not be loaded." });
  await expect(notice).toContainText("events refused");
  await expect(page.getByText("—", { exact: true })).toHaveCount(3);
  await page.goto("/devices");
  await expect(notice).toBeVisible();
});
