/**
 * System Status → Logs and Agents views: response schemas, severity map, filter ↔ URL codec, time
 * ranges, live-tail merging and export formatting. Pure functions, unit-tested.
 * Server side: supabase/migrations/20261212120000_system_logs_read.sql (and 20261212100000 for the
 * table). Every filter lives in the URL so a pasted link reproduces the exact view.
 */
import { z } from "zod";
import { csvCell } from "@/lib/export-csv";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const SEVERITIES = [
  { value: 10, key: "debug", label: "Debug" },
  { value: 20, key: "info", label: "Info" },
  { value: 30, key: "warn", label: "Warning" },
  { value: 40, key: "error", label: "Error" },
  { value: 50, key: "critical", label: "Critical" },
] as const;
export type Severity = (typeof SEVERITIES)[number]["value"];
const SEVERITY_VALUES: readonly number[] = SEVERITIES.map((s) => s.value);
export const DEFAULT_SEVERITIES: readonly Severity[] = [30, 40, 50];
export const isSeverity = (n: unknown): n is Severity => typeof n === "number" && SEVERITY_VALUES.includes(n);
export const severityLabel = (n: number): string => SEVERITIES.find((s) => s.value === n)?.label ?? `Level ${n}`;

export const SOURCES = [
  { value: "agent", label: "Agents" },
  { value: "edge", label: "Server functions" },
  { value: "cron", label: "Scheduled jobs" },
  { value: "db", label: "Database" },
  { value: "web", label: "Web console" },
  { value: "infra", label: "Infrastructure" },
] as const;
const SOURCE_VALUES: readonly string[] = SOURCES.map((s) => s.value);
export const sourceLabel = (s: string): string => SOURCES.find((x) => x.value === s)?.label ?? s;

export const RANGE_PRESETS = [
  { value: "15m", label: "Last 15 minutes", ms: 15 * 60_000 },
  { value: "1h", label: "Last hour", ms: 60 * 60_000 },
  { value: "24h", label: "Last 24 hours", ms: 24 * 60 * 60_000 },
  { value: "7d", label: "Last 7 days", ms: 7 * 24 * 60 * 60_000 },
] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number]["value"];
export const DEFAULT_RANGE: RangePreset = "24h";
export const MAX_RANGE_MS = 31 * 24 * 60 * 60_000;

/** Same limits as the server, so a bad link is fixed here instead of failing there. */
export const LIMITS = { search: 200, device: 128, modules: 20, rendered: 1000, exportRows: 100_000, exportPage: 2000 } as const;
export const SKEW_WARN_MS = 5 * 60_000;
export const LIVE_INTERVAL_MS = 5000;
export const LIVE_IDLE_STOP_MS = 30 * 60_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODULE_RE = /^[a-z][a-z0-9_.-]{0,63}$/;
export const isUuid = (s: string): boolean => UUID_RE.test(s.trim());

// ---------------------------------------------------------------------------
// Response schemas
// ---------------------------------------------------------------------------

const num = z.coerce.number();
const nullableNum = z.number().nullable().optional().transform((v) => v ?? null);

export const logRowSchema = z.object({
  id: num,
  occurred_at: z.string(),
  received_at: z.string(),
  company_id: z.string().nullable(),
  severity: z.number(),
  source: z.string(),
  module: z.string(),
  event: z.string().nullable(),
  message: z.string(),
  stack: z.string().nullable(),
  correlation_id: z.string().nullable(),
  device_id: z.string().nullable(),
  agent_version: z.string().nullable(),
  actor_id: z.string().nullable(),
  context: z.record(z.unknown()).nullable().transform((v) => v ?? {}),
  fingerprint: z.string(),
  repeat_count: num,
});
export type LogRow = z.infer<typeof logRowSchema>;

const cursorSchema = z.object({ occurred_at: z.string(), id: num });
export type LogCursor = z.infer<typeof cursorSchema>;

export const logPageSchema = z.object({
  rows: z.array(logRowSchema),
  more: z.boolean(),
  next_cursor: cursorSchema.nullable().optional().transform((v) => v ?? null),
});
export type LogPage = z.infer<typeof logPageSchema>;

export const logGroupSchema = z.object({
  fingerprint: z.string(),
  rows: num,
  occurrences: num,
  first_at: z.string(),
  last_at: z.string(),
  severity: z.number(),
  latest: logRowSchema,
});
export type LogGroup = z.infer<typeof logGroupSchema>;
export const logGroupsSchema = z.object({ rows: z.array(logGroupSchema) });

export const facetsSchema = z.object({
  by_severity: z.record(num),
  by_source: z.record(num),
  top_modules: z.array(z.object({ module: z.string(), n: num })),
  top_devices: z.array(z.object({ device_id: z.string(), n: num })),
  bucket_seconds: num,
  histogram: z.array(z.object({ bucket: z.string(), sev10: num, sev20: num, sev30: num, sev40: num, sev50: num })),
});
export type Facets = z.infer<typeof facetsSchema>;

export const logsSummarySchema = z.object({
  errors_1h: num,
  errors_24h: num,
  warnings_24h: num,
  top_errors: z.array(z.object({ fingerprint: z.string(), module: z.string(), message: z.string(), n: num, last_at: z.string() })),
  newest_critical: z.object({
    occurred_at: z.string(), module: z.string(), message: z.string(),
    device_id: z.string().nullable(), correlation_id: z.string().nullable(),
  }).nullable(),
  agents_unhealthy: num,
});
export type LogsSummary = z.infer<typeof logsSummarySchema>;

export const AGENT_FLAGS = {
  memory: "Memory over 300 MB",
  cpu: "CPU over 15 %",
  loop_stall: "Main loop stalled over 30 s",
  backlog: "Over 200 events waiting",
  send_failures: "3+ failed sends in a row",
  clock_jump: "Clock jumped",
  refused: "Server refused the agent",
  outdated: "Older than the newest agent here",
  no_recent_heartbeat: "No health report for 15 min",
} as const;
export type AgentFlag = keyof typeof AGENT_FLAGS;
export const agentFlagLabel = (f: string): string => (f in AGENT_FLAGS ? AGENT_FLAGS[f as AgentFlag] : f);

export const agentHealthRowSchema = z.object({
  company_id: z.string(),
  device_id: z.string(),
  username: z.string().nullable(),
  os: z.string().nullable(),
  status: z.string().nullable(),
  last_seen: z.string().nullable(),
  agent_version: z.string().nullable(),
  reported_at: z.string(),
  rss_mb: nullableNum,
  cpu_pct: nullableNum,
  threads: nullableNum,
  handles: nullableNum,
  loop_max_ms: nullableNum,
  loop_p95_ms: nullableNum,
  queue_events: nullableNum,
  spool_bytes: nullableNum,
  dropped_events: nullableNum,
  send_fail_streak: nullableNum,
  last_http_status: nullableNum,
  clock_jump_s: nullableNum,
  auth_refused: nullableNum,
  log_level: z.string().nullable(),
  flags: z.array(z.string()).nullable().transform((v) => v ?? []),
});
export type AgentHealthRow = z.infer<typeof agentHealthRowSchema>;
export const agentHealthSchema = z.object({
  rows: z.array(agentHealthRowSchema),
  devices_without_metrics: num,
  latest_version: z.string().nullable(),
});
export const AGENT_SORTS = ["last_seen", "rss", "cpu", "loop", "backlog", "fails"] as const;
export type AgentSort = (typeof AGENT_SORTS)[number];

// ---------------------------------------------------------------------------
// Filters ↔ URL
// ---------------------------------------------------------------------------

export interface LogFilters {
  range: RangePreset | "custom";
  /** Custom range (ISO), only with range = "custom". */
  from: string | null;
  to: string | null;
  /** "Clear view": hide rows before this time (ISO). Nothing is deleted. */
  since: string | null;
  /** Empty = every severity. */
  severities: Severity[];
  sources: string[];
  modules: string[];
  device: string | null;
  correlation: string | null;
  q: string;
  group: boolean;
  live: boolean;
  /** Platform admins: one company; null = all. */
  company: string | null;
}

export const DEFAULT_FILTERS: LogFilters = {
  range: DEFAULT_RANGE, from: null, to: null, since: null, severities: [...DEFAULT_SEVERITIES], sources: [], modules: [],
  device: null, correlation: null, q: "", group: false, live: false, company: null,
};

const validIso = (s: string | null): string | null => {
  if (!s || s.length > 40) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
const list = (s: string | null): string[] =>
  s ? [...new Set(s.split(",").map((x) => x.trim()).filter(Boolean))] : [];

/** Reads filters from the URL; anything malformed falls back to the default instead of failing. */
export function parseLogFilters(params: URLSearchParams): LogFilters {
  const rangeParam = params.get("range");
  const preset = RANGE_PRESETS.find((p) => p.value === rangeParam)?.value;
  const from = validIso(params.get("from"));
  const to = validIso(params.get("to"));
  const custom = rangeParam === "custom" && from !== null && to !== null;
  const sevParam = params.get("sev");
  const severities = sevParam === null
    ? [...DEFAULT_SEVERITIES]
    : sevParam === "all" ? [] : list(sevParam).map(Number).filter(isSeverity).sort((a, b) => a - b);
  const device = (params.get("device") ?? "").trim();
  const correlation = (params.get("cid") ?? "").trim();
  const company = (params.get("company") ?? "").trim();
  return {
    range: custom ? "custom" : preset ?? DEFAULT_RANGE,
    from: custom ? from : null,
    to: custom ? to : null,
    since: validIso(params.get("since")),
    severities: sevParam !== null && sevParam !== "all" && severities.length === 0 ? [...DEFAULT_SEVERITIES] : severities,
    sources: list(params.get("src")).filter((s) => SOURCE_VALUES.includes(s)),
    modules: list(params.get("mod")).filter((m) => MODULE_RE.test(m)).slice(0, LIMITS.modules),
    device: device && device.length <= LIMITS.device ? device : null,
    correlation: isUuid(correlation) ? correlation.toLowerCase() : null,
    q: (params.get("q") ?? "").slice(0, LIMITS.search),
    group: params.get("group") === "1",
    live: params.get("live") === "1" && !custom,
    company: isUuid(company) ? company.toLowerCase() : null,
  };
}

const LOG_PARAM_KEYS = ["range", "from", "to", "since", "sev", "src", "mod", "device", "cid", "q", "group", "live", "company"] as const;

/** Writes filters into the URL, keeping unrelated params (such as ?view=); defaults are left out. */
export function writeLogFilters(base: URLSearchParams, f: LogFilters): URLSearchParams {
  const next = new URLSearchParams(base);
  for (const k of LOG_PARAM_KEYS) next.delete(k);
  const set = (k: string, v: string | null | undefined) => { if (v) next.set(k, v); };
  if (f.range === "custom" && f.from && f.to) {
    next.set("range", "custom");
    next.set("from", f.from);
    next.set("to", f.to);
  } else if (f.range !== DEFAULT_RANGE) {
    set("range", f.range === "custom" ? null : f.range);
  }
  set("since", f.since);
  const sameAsDefault = f.severities.length === DEFAULT_SEVERITIES.length && f.severities.every((s) => DEFAULT_SEVERITIES.includes(s));
  if (!sameAsDefault) next.set("sev", f.severities.length === 0 ? "all" : [...f.severities].sort((a, b) => a - b).join(","));
  set("src", f.sources.join(","));
  set("mod", f.modules.join(","));
  set("device", f.device);
  set("cid", f.correlation);
  set("q", f.q.trim());
  if (f.group) next.set("group", "1");
  if (f.live && f.range !== "custom") next.set("live", "1");
  set("company", f.company);
  return next;
}

// ---------------------------------------------------------------------------
// Time range
// ---------------------------------------------------------------------------

export type ResolvedRange = { from: string; to: string; error: null } | { from: string; to: string; error: string };

/**
 * The [from, to) window to query. Presets end one minute after now, so rows from agents whose
 * clocks run slightly ahead still show. "Clear view" (since) moves the start forward only.
 * An unusable custom range falls back to the default preset and says why.
 */
export function resolveRange(f: LogFilters, now: number = Date.now()): ResolvedRange {
  let from: number;
  let to: number;
  let error: string | null = null;
  const preset = RANGE_PRESETS.find((p) => p.value === f.range);
  if (preset) {
    to = now + 60_000;
    from = now - preset.ms;
  } else {
    from = f.from ? Date.parse(f.from) : NaN;
    to = f.to ? Date.parse(f.to) : NaN;
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) error = "The start of the time range must be before its end.";
    else if (to - from > MAX_RANGE_MS) error = "The time range can be at most 31 days.";
    if (error) {
      to = now + 60_000;
      from = now - RANGE_PRESETS.find((p) => p.value === DEFAULT_RANGE)!.ms;
    }
  }
  const since = f.since ? Date.parse(f.since) : NaN;
  if (Number.isFinite(since) && since > from && since < to) from = since;
  const out = { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
  return error ? { ...out, error } : { ...out, error: null };
}

/** Arguments shared by system_logs_query, _facets and _export. */
export function filterArgs(f: LogFilters, range: { from: string; to: string }) {
  return {
    _from: range.from,
    _to: range.to,
    _severities: f.severities.length > 0 ? f.severities : null,
    _sources: f.sources.length > 0 ? f.sources : null,
    _modules: f.modules.length > 0 ? f.modules : null,
    _device_id: f.device,
    _correlation_id: f.correlation,
    _q: f.q.trim().length >= 2 ? f.q.trim() : null,
    _company_id: f.company,
  };
}

/** Zoom to one histogram bar: a custom range covering it (live is turned off by custom ranges). */
export function zoomToBucket(f: LogFilters, bucketIso: string, bucketSeconds: number): LogFilters {
  const start = Date.parse(bucketIso);
  if (!Number.isFinite(start) || !(bucketSeconds > 0)) return f;
  return { ...f, range: "custom", from: new Date(start).toISOString(), to: new Date(start + bucketSeconds * 1000).toISOString(), live: false };
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

export function clockSkewMs(row: Pick<LogRow, "occurred_at" | "received_at">): number {
  const d = Date.parse(row.received_at) - Date.parse(row.occurred_at);
  return Number.isFinite(d) ? d : 0;
}
export const hasClockSkew = (row: Pick<LogRow, "occurred_at" | "received_at">): boolean => Math.abs(clockSkewMs(row)) > SKEW_WARN_MS;

export const maxRowId = (...lists: readonly (readonly Pick<LogRow, "id">[])[]): number | null => {
  let m: number | null = null;
  for (const l of lists) for (const r of l) if (m === null || r.id > m) m = r.id;
  return m;
};

const newestFirst = (a: LogRow, b: LogRow) =>
  a.occurred_at === b.occurred_at ? b.id - a.id : a.occurred_at < b.occurred_at ? 1 : -1;

/**
 * Adds rows from the live tail to the rendered list: deduplicated by id, newest first, at most
 * `cap` rows (the oldest are dropped, since live mode is about the top of the list).
 */
export function mergeTail(current: readonly LogRow[], incoming: readonly LogRow[], cap: number = LIMITS.rendered): LogRow[] {
  if (incoming.length === 0) return current.slice(0, cap);
  const byId = new Map<number, LogRow>();
  for (const r of current) byId.set(r.id, r);
  for (const r of incoming) byId.set(r.id, r);
  return [...byId.values()].sort(newestFirst).slice(0, cap);
}

/**
 * Appends an older page. Past `cap`, the newest rows are dropped from the top (the user is reading
 * further back); `droppedTop` says how many, so the view can offer to jump back to the newest.
 */
export function appendOlder(current: readonly LogRow[], older: readonly LogRow[], cap: number = LIMITS.rendered): { rows: LogRow[]; droppedTop: number } {
  const seen = new Set(current.map((r) => r.id));
  const all = [...current, ...older.filter((r) => !seen.has(r.id))];
  const droppedTop = Math.max(0, all.length - cap);
  return { rows: all.slice(droppedTop), droppedTop };
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export const EXPORT_COLUMNS = [
  "occurred_at", "received_at", "severity", "source", "module", "event", "message", "repeat_count",
  "device_id", "agent_version", "correlation_id", "company_id", "stack", "context",
] as const;

function exportValue(row: LogRow, col: (typeof EXPORT_COLUMNS)[number]): unknown {
  if (col === "severity") return severityLabel(row.severity);
  if (col === "context") return Object.keys(row.context).length > 0 ? JSON.stringify(row.context) : "";
  return row[col];
}

/** CSV lines for one page (no header); cells that look like formulas get a ' prefix. */
export function csvLines(rows: readonly LogRow[]): string {
  return rows.map((r) => EXPORT_COLUMNS.map((c) => csvCell(exportValue(r, c))).join(",")).join("\r\n");
}
export const csvHeader = (): string => EXPORT_COLUMNS.join(",");

/** One JSON object per line, same fields as the CSV (severity as a number and a label). */
export function ndjsonLines(rows: readonly LogRow[]): string {
  return rows.map((r) => JSON.stringify({
    occurred_at: r.occurred_at, received_at: r.received_at, severity: r.severity, severity_label: severityLabel(r.severity),
    source: r.source, module: r.module, event: r.event, message: r.message, repeat_count: r.repeat_count,
    device_id: r.device_id, agent_version: r.agent_version, correlation_id: r.correlation_id, company_id: r.company_id,
    stack: r.stack, context: r.context,
  })).join("\n");
}

export function exportFilename(format: "csv" | "ndjson", range: { from: string; to: string }): string {
  const d = (iso: string) => iso.slice(0, 16).replace(/[:T]/g, "-");
  return `system-logs_${d(range.from)}_${d(range.to)}.${format}`;
}

/**
 * Histogram rows for the chart, one per bucket across the whole range (empty buckets as zeros, so
 * gaps in time show as gaps). Buckets are aligned to whole multiples of the bucket size (UTC),
 * like date_bin on the server, so a bar labelled 14:45 holds 14:45:00-14:45:59.
 */
export function histogramData(
  f: Facets | undefined,
  range?: { from: string; to: string },
): { t: number; bucket: string; sev10: number; sev20: number; sev30: number; sev40: number; sev50: number }[] {
  if (!f) return [];
  const rows = f.histogram
    .map((h) => ({ ...h, t: Date.parse(h.bucket) }))
    .filter((h) => Number.isFinite(h.t))
    .sort((a, b) => a.t - b.t);
  const step = f.bucket_seconds * 1000;
  const from = range ? Date.parse(range.from) : NaN;
  const start = step > 0 ? Math.floor(from / step) * step : NaN;
  const end = range ? Date.parse(range.to) : NaN;
  if (!(step > 0) || !Number.isFinite(start) || !Number.isFinite(end) || end <= start || (end - start) / step > 1000) return rows;
  const byIndex = new Map(rows.map((r) => [Math.round((r.t - start) / step), r]));
  const out: ReturnType<typeof histogramData> = [];
  for (let i = 0, t = start; t < end; i++, t = start + i * step) {
    const r = byIndex.get(i);
    out.push(r ? { ...r, t } : { t, bucket: new Date(t).toISOString(), sev10: 0, sev20: 0, sev30: 0, sev40: 0, sev50: 0 });
  }
  return out;
}
