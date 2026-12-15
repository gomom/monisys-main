import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test, expect, type APIRequestContext, type Page } from "../playwright-fixture";

// Phase 3 end-to-end: System Status → Logs (tasks/system-status-logs.md, 2.7). Credentials and keys
// only from the environment; each test skips when what it needs is not set:
//   E2E_BASE_URL   console, e.g. http://127.0.0.1:28081
//   E2E_API_URL    API (Supabase gateway), e.g. http://127.0.0.1:28080
//   E2E_EMAIL / E2E_PASSWORD                     an admin of the company below
//   E2E_AGENT_KEY                                an agent key of that company (seeds log rows like an agent)
//   E2E_COMPANY_ADMIN_EMAIL / _PASSWORD          a company admin who is NOT a platform admin (isolation test)
//   E2E_OTHER_AGENT_KEY (optional)               an agent key of another company (isolation test)
//   E2E_AUDITOR_EMAIL / E2E_AUDITOR_PASSWORD     an auditor of the company
// Seeded rows use device "e2e-logs" and a unique marker; they expire with normal log retention.
const env = process.env;
const api = env.E2E_API_URL?.replace(/\/+$/, "");
const admin = { email: env.E2E_EMAIL, password: env.E2E_PASSWORD };
const companyAdmin = { email: env.E2E_COMPANY_ADMIN_EMAIL, password: env.E2E_COMPANY_ADMIN_PASSWORD };
const auditor = { email: env.E2E_AUDITOR_EMAIL, password: env.E2E_AUDITOR_PASSWORD };
const agentKey = env.E2E_AGENT_KEY;
const otherKey = env.E2E_OTHER_AGENT_KEY;

type Creds = { email?: string; password?: string };
const LOGS = "/admin/system-status?view=logs";

async function signIn(page: Page, c: Creds) {
  await page.goto("/login");
  await page.locator("#email").fill(c.email as string);
  await page.locator("#password").fill(c.password as string);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

/** Sends log rows the way an agent does (agent-ingest, `logs` field). */
async function sendLogs(request: APIRequestContext, key: string, rows: { level: number; module: string; message: string }[], cid?: string) {
  const now = Date.now() / 1000;
  const res = await request.post(`${api}/functions/v1/agent-ingest`, {
    headers: { "x-api-key": key, "content-type": "application/json", ...(cid ? { "x-correlation-id": cid } : {}) },
    data: {
      device_id: "e2e-logs", username: "e2e", os: "Linux", agent_version: "e2e", events: [],
      logs: rows.map((r, i) => ({ ts: now + i / 1000, ...r })),
    },
  });
  expect(res.status(), await res.text()).toBe(200);
}

/** The signed-in session's API headers, taken from the console's own request (never printed). */
async function apiHeaders(page: Page, open: () => Promise<unknown>): Promise<{ base: string; headers: Record<string, string> }> {
  const req = page.waitForRequest((r) => r.url().includes("/rest/v1/rpc/system_logs_query"));
  await open();
  const r = await req;
  const h = r.headers();
  return { base: new URL(r.url()).origin, headers: { apikey: h["apikey"], authorization: h["authorization"], "content-type": "application/json" } };
}

/**
 * A marker unique to this run, in letters the server's dedup does not ignore: repeats within 60 s
 * are merged by fingerprint, which drops digits and hex runs, so "e2e123" and "e2e456" would merge.
 */
const marker = (prefix: string) => `${prefix}${Array.from({ length: 12 }, () => "ghjkmnpqrstvwxyz"[Math.floor(Math.random() * 16)]).join("")}`;

const range = () => ({ _from: new Date(Date.now() - 15 * 60_000).toISOString(), _to: new Date(Date.now() + 60_000).toISOString() });

test("system status requires sign-in", async ({ page }) => {
  await page.goto(LOGS);
  await expect(page).toHaveURL(/\/login$/);
});

test.describe("admin", () => {
  test.skip(!api || !admin.email || !admin.password || !agentKey, "set E2E_API_URL, E2E_EMAIL, E2E_PASSWORD and E2E_AGENT_KEY to run");

  test("filter by severity, module and search; the URL reproduces the view", async ({ page, request, context }) => {
    const m = marker("e2e");
    await sendLogs(request, agentKey as string, [
      { level: 30, module: "agent.e2e_alpha", message: `${m} alpha warning` },
      { level: 40, module: "agent.e2e_beta", message: `${m} beta error` },
      { level: 20, module: "agent.e2e_alpha", message: `${m} gamma info` },
    ]);
    await signIn(page, admin);
    await page.goto(`${LOGS}&range=15m&sev=all&q=${m}`);
    for (const t of ["alpha warning", "beta error", "gamma info"]) await expect(page.getByText(`${m} ${t}`)).toBeVisible({ timeout: 15_000 });

    // Severity: turning Info off hides the info row.
    await page.getByRole("group", { name: "Severity" }).getByRole("button", { name: /^Info/ }).click();
    await expect(page.getByText(`${m} gamma info`)).toHaveCount(0);
    await expect(page.getByText(`${m} beta error`)).toBeVisible();
    expect(new URL(page.url()).searchParams.get("sev")).toBe("10,30,40,50");

    // Module: only agent.e2e_beta.
    await page.getByRole("button", { name: /^Modules/ }).click();
    await page.getByLabel("agent.e2e_beta").check();
    await page.keyboard.press("Escape");
    await expect(page.getByText(`${m} alpha warning`)).toHaveCount(0);
    await expect(page.getByText(`${m} beta error`)).toBeVisible();
    expect(new URL(page.url()).searchParams.get("mod")).toBe("agent.e2e_beta");

    // A pasted link reproduces the exact view.
    const link = page.url();
    const second = await context.newPage();
    await second.goto(link);
    await expect(second.getByText(`${m} beta error`)).toBeVisible({ timeout: 15_000 });
    await expect(second.getByText(`${m} alpha warning`)).toHaveCount(0);
    await expect(second.getByRole("button", { name: "Modules (1)" })).toBeVisible();
    await second.close();

    // Search narrows further (300 ms debounce).
    await page.getByRole("button", { name: "Clear filters" }).click();
    await page.getByLabel("Search messages").fill(`${m} alpha`);
    await expect(page.getByText(`${m} alpha warning`)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(`${m} beta error`)).toHaveCount(0);
  });

  test("live tail picks up a new row", async ({ page, request }) => {
    const m = marker("e2elive");
    await signIn(page, admin);
    await page.goto(`${LOGS}&range=15m&sev=all&live=1&q=${m}`);
    await expect(page.getByText("No log entries match these filters.")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Live: checking every 5 seconds/)).toBeVisible();
    await sendLogs(request, agentKey as string, [{ level: 40, module: "agent.e2e_live", message: `${m} arrived` }]);
    await expect(page.getByText(`${m} arrived`)).toBeVisible({ timeout: 20_000 });
  });

  test("export downloads the filtered rows and is audited", async ({ page, request }) => {
    const m = marker("e2eexp");
    await sendLogs(request, agentKey as string, [{ level: 50, module: "agent.e2e_export", message: `=cmd|' /C calc'!A0 ${m}` }]);
    await signIn(page, admin);
    const { base, headers } = await apiHeaders(page, () => page.goto(`${LOGS}&range=15m&sev=all&q=${m}`));
    await expect(page.getByText(`=cmd|' /C calc'!A0 ${m}`)).toBeVisible({ timeout: 15_000 });
    const started = new Date(Date.now() - 5000).toISOString();

    await page.getByRole("button", { name: "Export" }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: /CSV/ }).click();
    const file = await (await download).path();
    const csv = await readFile(file as string, "utf8");
    expect(csv).toContain("occurred_at,received_at,severity");
    expect(csv).toContain(m);
    expect(csv).toContain(`'=cmd`); // a message starting with = is neutralised for spreadsheets
    expect(csv.split("\r\n").filter(Boolean)).toHaveLength(2);

    const audit = await request.get(`${base}/rest/v1/audit_events?action=eq.system_logs.exported&occurred_at=gte.${encodeURIComponent(started)}&select=action,details&order=occurred_at.desc&limit=1`, { headers });
    expect(audit.status()).toBe(200);
    const [ev] = (await audit.json()) as { action: string; details: { format: string; search: boolean } }[];
    expect(ev).toMatchObject({ action: "system_logs.exported", details: { format: "csv", search: true } });
    expect(JSON.stringify(ev)).not.toContain(m);
  });
});

test.describe("company admin isolation", () => {
  test.skip(!api || !companyAdmin.email || !companyAdmin.password, "set E2E_API_URL and E2E_COMPANY_ADMIN_EMAIL / _PASSWORD to run");

  test("sees neither platform-wide rows nor another company's rows", async ({ page, request }) => {
    // A refused key writes a platform-wide row (company_id NULL) with our correlation ID.
    const cid = randomUUID();
    const refused = await request.post(`${api}/functions/v1/agent-ingest`, {
      headers: { "x-api-key": `msk_e2e_not_a_key_${Date.now()}`, "content-type": "application/json", "x-correlation-id": cid },
      data: { device_id: "e2e-logs", username: "e2e", events: [] },
    });
    expect(refused.status()).toBe(401);
    const m = marker("e2eother");
    if (otherKey) await sendLogs(request, otherKey, [{ level: 50, module: "agent.e2e_other", message: `${m} other company` }]);

    await signIn(page, companyAdmin);
    const { base, headers } = await apiHeaders(page, () => page.goto(`${LOGS}&range=15m&sev=all&cid=${cid}`));
    await expect(page.getByText("No log entries match these filters.")).toBeVisible({ timeout: 15_000 });

    const byCid = await request.post(`${base}/rest/v1/rpc/system_logs_query`, { headers, data: { ...range(), _correlation_id: cid } });
    expect(byCid.status()).toBe(200);
    expect((await byCid.json()).rows).toEqual([]);
    if (otherKey) {
      const bySearch = await request.post(`${base}/rest/v1/rpc/system_logs_query`, { headers, data: { ...range(), _q: m } });
      expect((await bySearch.json()).rows).toEqual([]);
    }
    // Asking for another company or reading the table directly is refused.
    const other = await request.post(`${base}/rest/v1/rpc/system_logs_query`, { headers, data: { ...range(), _company_id: randomUUID() } });
    expect(other.status()).toBeGreaterThanOrEqual(400);
    const table = await request.get(`${base}/rest/v1/system_logs?select=id&limit=1`, { headers });
    expect(table.status()).toBeGreaterThanOrEqual(400);
    const del = await request.post(`${base}/rest/v1/rpc/system_logs_delete`, {
      headers, data: { _before: new Date(Date.now() - 86_400_000).toISOString(), _max_severity: 20, _reason: "e2e must be refused" },
    });
    expect(del.status()).toBeGreaterThanOrEqual(400);
  });
});

test.describe("auditor", () => {
  test.skip(!auditor.email || !auditor.password, "set E2E_AUDITOR_EMAIL and E2E_AUDITOR_PASSWORD to run");

  test("reads logs but cannot export or open the other views", async ({ page, request }) => {
    await signIn(page, auditor);
    const { base, headers } = await apiHeaders(page, () => page.goto("/admin/system-status"));
    await expect(page).toHaveURL(/\/admin\/system-status/);
    await expect(page.getByLabel("Search messages")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("tab", { name: "Overview" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Export" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Delete logs/ })).toHaveCount(0);

    const read = await request.post(`${base}/rest/v1/rpc/system_logs_query`, { headers, data: range() });
    expect(read.status()).toBe(200);
    const exp = await request.post(`${base}/rest/v1/rpc/system_logs_export`, { headers, data: { ...range(), _format: "csv" } });
    expect(exp.status()).toBeGreaterThanOrEqual(400);
    expect(await exp.text()).toMatch(/not allowed/);
    const health = await request.post(`${base}/rest/v1/rpc/agent_health`, { headers, data: {} });
    expect(health.status()).toBeGreaterThanOrEqual(400);
  });
});
