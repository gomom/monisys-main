import { describe, it, expect } from "vitest";
import { allowedViews, resolveView, type PageView } from "@/lib/pageViews";
import { roleRedirect } from "@/lib/roles";
import {
  agentHealthSchema, appendOlder, csvHeader, csvLines, DEFAULT_FILTERS, DEFAULT_SEVERITIES, exportFilename, facetsSchema, filterArgs,
  hasClockSkew, histogramData, LIMITS, type LogFilters, logGroupsSchema, logPageSchema, type LogRow, logsSummarySchema, maxRowId,
  mergeTail, ndjsonLines, parseLogFilters, resolveRange, writeLogFilters, zoomToBucket,
} from "@/lib/system-logs";

const NOW = Date.parse("2026-12-12T12:00:00.000Z");
const CID = "aaaaaaaa-0000-4000-8000-000000000007";

const row = (id: number, occurred_at: string, extra: Partial<LogRow> = {}): LogRow => ({
  id, occurred_at, received_at: occurred_at, company_id: "c1", severity: 40, source: "agent", module: "agent.sender",
  event: null, message: `m${id}`, stack: null, correlation_id: null, device_id: "d1", agent_version: "4.6.2", actor_id: null,
  context: {}, fingerprint: "0".repeat(32), repeat_count: 1, ...extra,
});
const p = (q: string) => parseLogFilters(new URLSearchParams(q));

describe("log filters ↔ URL", () => {
  it("defaults: last 24 h, warning and above, nothing else", () => {
    expect(p("")).toEqual(DEFAULT_FILTERS);
    expect(DEFAULT_FILTERS.severities).toEqual([...DEFAULT_SEVERITIES]);
    expect(writeLogFilters(new URLSearchParams("view=logs"), DEFAULT_FILTERS).toString()).toBe("view=logs");
  });

  it("round-trips every filter and keeps unrelated params", () => {
    const f: LogFilters = {
      range: "custom", from: "2026-12-10T08:00:00.000Z", to: "2026-12-10T09:30:00.000Z", since: "2026-12-10T08:15:00.000Z",
      severities: [20, 50], sources: ["agent", "edge"], modules: ["agent.sender", "edge.ingest"], device: "win-01", correlation: CID,
      q: 'timeout -"read error"', group: true, live: false, company: "94578e05-e5c7-43bf-b65f-23ed78695f31",
    };
    const url = writeLogFilters(new URLSearchParams("view=logs&other=1"), f);
    expect(url.get("view")).toBe("logs");
    expect(url.get("other")).toBe("1");
    expect(parseLogFilters(url)).toEqual(f);
  });

  it("all severities is stored as sev=all, distinct from the default", () => {
    const url = writeLogFilters(new URLSearchParams(), { ...DEFAULT_FILTERS, severities: [] });
    expect(url.get("sev")).toBe("all");
    expect(parseLogFilters(url).severities).toEqual([]);
  });

  it("drops anything malformed instead of failing", () => {
    const f = p("range=1y&sev=99,abc&src=agent,evil&mod=Agent.Bad,agent.ok,a;drop&cid=not-a-uuid&company=x&group=yes&from=2026-01-01&to=nope");
    expect(f.range).toBe("24h");
    expect(f.severities).toEqual([...DEFAULT_SEVERITIES]);
    expect(f.sources).toEqual(["agent"]);
    expect(f.modules).toEqual(["agent.ok"]);
    expect(f.correlation).toBeNull();
    expect(f.company).toBeNull();
    expect(f.group).toBe(false);
    expect(f.from).toBeNull();
  });

  it("caps search, device and module lists at the server's limits", () => {
    const f = p(`q=${"a".repeat(500)}&device=${"d".repeat(129)}&mod=${Array.from({ length: 30 }, (_, i) => `m${i}`).join(",")}`);
    expect(f.q).toHaveLength(LIMITS.search);
    expect(f.device).toBeNull();
    expect(f.modules).toHaveLength(LIMITS.modules);
  });

  it("live only with a preset range", () => {
    expect(p("live=1").live).toBe(true);
    expect(p(`range=custom&from=2026-12-10T08:00:00Z&to=2026-12-10T09:00:00Z&live=1`).live).toBe(false);
    expect(writeLogFilters(new URLSearchParams(), { ...DEFAULT_FILTERS, range: "custom", from: "2026-12-10T08:00:00.000Z", to: "2026-12-10T09:00:00.000Z", live: true }).get("live")).toBeNull();
  });

  it("a custom range missing an end falls back to the default preset", () => {
    expect(p("range=custom&from=2026-12-10T08:00:00Z").range).toBe("24h");
  });
});

describe("resolveRange", () => {
  it("presets end a minute after now", () => {
    const r = resolveRange({ ...DEFAULT_FILTERS, range: "1h" }, NOW);
    expect(r).toEqual({ from: "2026-12-12T11:00:00.000Z", to: "2026-12-12T12:01:00.000Z", error: null });
  });

  it("clear view moves the start forward only", () => {
    expect(resolveRange({ ...DEFAULT_FILTERS, range: "1h", since: "2026-12-12T11:45:00.000Z" }, NOW).from).toBe("2026-12-12T11:45:00.000Z");
    expect(resolveRange({ ...DEFAULT_FILTERS, range: "1h", since: "2026-12-11T00:00:00.000Z" }, NOW).from).toBe("2026-12-12T11:00:00.000Z");
  });

  it("refuses ranges the server would refuse, and says why", () => {
    const back = resolveRange({ ...DEFAULT_FILTERS, range: "custom", from: "2026-12-12T10:00:00.000Z", to: "2026-12-12T09:00:00.000Z" }, NOW);
    expect(back.error).toMatch(/before/);
    expect(back.from).toBe("2026-12-11T12:00:00.000Z");
    const long = resolveRange({ ...DEFAULT_FILTERS, range: "custom", from: "2026-10-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" }, NOW);
    expect(long.error).toMatch(/31 days/);
  });

  it("filterArgs: empty lists and short searches become null", () => {
    const a = filterArgs({ ...DEFAULT_FILTERS, severities: [], q: " a " }, { from: "f", to: "t" });
    expect(a).toEqual({ _from: "f", _to: "t", _severities: null, _sources: null, _modules: null, _device_id: null, _correlation_id: null, _q: null, _company_id: null });
    expect(filterArgs({ ...DEFAULT_FILTERS, q: "  disk full " }, { from: "f", to: "t" })._q).toBe("disk full");
  });

  it("zooming to a bar makes a custom range of that bucket and stops live", () => {
    const z = zoomToBucket({ ...DEFAULT_FILTERS, live: true }, "2026-12-12T10:00:00+00:00", 900);
    expect(z).toMatchObject({ range: "custom", from: "2026-12-12T10:00:00.000Z", to: "2026-12-12T10:15:00.000Z", live: false });
    expect(zoomToBucket(DEFAULT_FILTERS, "garbage", 900)).toBe(DEFAULT_FILTERS);
  });
});

describe("rendered rows", () => {
  it("live tail: dedup by id, newest first, capped", () => {
    const cur = [row(3, "2026-12-12T11:59:03Z"), row(2, "2026-12-12T11:59:02Z")];
    const merged = mergeTail(cur, [row(3, "2026-12-12T11:59:03Z", { repeat_count: 4 }), row(5, "2026-12-12T11:59:05Z"), row(4, "2026-12-12T11:59:05Z")]);
    expect(merged.map((r) => r.id)).toEqual([5, 4, 3, 2]);
    expect(merged.find((r) => r.id === 3)?.repeat_count).toBe(4);
    expect(mergeTail(cur, [row(9, "2026-12-12T11:59:09Z")], 2).map((r) => r.id)).toEqual([9, 3]);
  });

  it("load older past the cap drops the newest rows from the top", () => {
    const cur = Array.from({ length: 5 }, (_, i) => row(100 - i, `2026-12-12T11:00:0${9 - i}Z`));
    const older = [row(95, "2026-12-12T10:59:00Z"), row(94, "2026-12-12T10:58:00Z"), row(96, "dup")];
    const { rows, droppedTop } = appendOlder(cur, [...older.slice(0, 2), { ...cur[4] }], 6);
    expect(droppedTop).toBe(1);
    expect(rows.map((r) => r.id)).toEqual([99, 98, 97, 96, 95, 94]);
  });

  it("maxRowId over several lists, null when empty", () => {
    expect(maxRowId([], [])).toBeNull();
    expect(maxRowId([row(4, "x")], [row(9, "x"), row(2, "x")])).toBe(9);
  });

  it("flags device clocks more than 5 minutes off", () => {
    expect(hasClockSkew(row(1, "2026-12-12T11:00:00Z", { received_at: "2026-12-12T11:04:59Z" }))).toBe(false);
    expect(hasClockSkew(row(1, "2026-12-12T11:00:00Z", { received_at: "2026-12-12T11:06:00Z" }))).toBe(true);
    expect(hasClockSkew(row(1, "2026-12-12T11:10:00Z", { received_at: "2026-12-12T11:00:00Z" }))).toBe(true);
  });
});

describe("export formats", () => {
  it("CSV: header, labels, formula cells neutralised, context as JSON", () => {
    const r = row(1, "2026-12-12T11:00:00Z", { message: "=HYPERLINK(\"http://x\")", context: { path: "C:\\x" }, severity: 50 });
    const line = csvLines([r]);
    expect(csvHeader().split(",")[0]).toBe("occurred_at");
    expect(line).toContain("Critical");
    expect(line).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(line).toContain(`"{""path"":""C:\\\\x""}"`);
    expect(csvLines([])).toBe("");
  });

  it("NDJSON: one parseable object per row", () => {
    const out = ndjsonLines([row(1, "2026-12-12T11:00:00Z"), row(2, "2026-12-12T11:00:01Z", { message: "line\nbreak" })]);
    const lines = out.split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1])).toMatchObject({ message: "line\nbreak", severity: 40, severity_label: "Error" });
  });

  it("file names carry the range and no colons", () => {
    expect(exportFilename("csv", { from: "2026-12-12T11:00:00.000Z", to: "2026-12-12T12:01:00.000Z" })).toBe("system-logs_2026-12-12-11-00_2026-12-12-12-01.csv");
  });
});

describe("response schemas", () => {
  it("parse what the RPCs return", () => {
    const r = { ...row(7, "2026-12-12T11:00:00.123+00:00"), context: null };
    expect(logPageSchema.parse({ rows: [r], more: true, next_cursor: { occurred_at: r.occurred_at, id: 7 } }).rows[0].context).toEqual({});
    expect(logPageSchema.parse({ rows: [], more: false, next_cursor: null }).next_cursor).toBeNull();
    expect(logGroupsSchema.parse({ rows: [{ fingerprint: "f", rows: 3, occurrences: 9, first_at: "a", last_at: "b", severity: 40, latest: r }], more: false, grouped: true }).rows[0].occurrences).toBe(9);
    const facets = facetsSchema.parse({
      by_severity: { 40: 2 }, by_source: {}, top_modules: [], top_devices: [], bucket_seconds: 900,
      histogram: [{ bucket: "2026-12-12T11:15:00+00:00", sev10: 0, sev20: 0, sev30: 0, sev40: 2, sev50: 0 }, { bucket: "2026-12-12T11:00:00+00:00", sev10: 1, sev20: 0, sev30: 0, sev40: 0, sev50: 0 }],
    });
    expect(histogramData(facets).map((h) => h.sev10)).toEqual([1, 0]);
    // Across a range, empty buckets are filled so gaps in time stay visible.
    const filled = histogramData(facets, { from: "2026-12-12T10:45:00.000Z", to: "2026-12-12T11:45:00.000Z" });
    expect(filled.map((h) => h.bucket.slice(11, 16))).toEqual(["10:45", "11:00", "11:15", "11:30"]);
    expect(filled.map((h) => h.sev10 + h.sev40)).toEqual([0, 1, 2, 0]);
    expect(logsSummarySchema.parse({ errors_1h: 0, errors_24h: 1, warnings_24h: 2, top_errors: [], newest_critical: null, agents_unhealthy: 0 }).errors_24h).toBe(1);
    expect(agentHealthSchema.parse({ rows: [], devices_without_metrics: 3, latest_version: null }).devices_without_metrics).toBe(3);
  });

  it("reject a response of the wrong shape", () => {
    expect(() => logPageSchema.parse({ rows: [{ id: 1 }], more: false })).toThrow();
  });
});

describe("System Status views by role", () => {
  const C = (() => null) as unknown as PageView["component"];
  const views: PageView[] = [
    { value: "overview", label: "Overview", description: "", roles: ["admin"], component: C },
    { value: "agents", label: "Agents", description: "", roles: ["admin"], component: C },
    { value: "logs", label: "Logs", description: "", roles: ["admin", "auditor"], component: C },
  ];
  const lic = { isValid: true, plan: "enterprise" };

  it("admins get every view, auditors only Logs, others none", () => {
    expect(allowedViews(views, lic, ["admin"]).map((v) => v.value)).toEqual(["overview", "agents", "logs"]);
    expect(allowedViews(views, lic, ["auditor"]).map((v) => v.value)).toEqual(["logs"]);
    expect(resolveView("overview", allowedViews(views, lic, ["auditor"]))?.value).toBe("logs");
    expect(allowedViews(views, lic, ["manager"])).toEqual([]);
    expect(allowedViews(views, lic)).toEqual([]);
  });

  it("views without roles still follow the plan only", () => {
    const open: PageView[] = [{ value: "a", label: "A", description: "", component: C }];
    expect(allowedViews(open, lic, []).map((v) => v.value)).toEqual(["a"]);
  });

  it("auditors may open the page; employees may not", () => {
    expect(roleRedirect(["auditor"], "/admin/system-status")).toBeNull();
    expect(roleRedirect(["employee"], "/admin/system-status")).toBe("/me");
  });
});
