/**
 * Analytics helpers for K2 (Workforce dashboard, Live monitoring).
 * Periods are whole local days in the company time zone, sent to the API as UTC instants;
 * the API then reads its daily model (see supabase/migrations/20261201100200_k2_dashboard.sql).
 */
import { z } from "zod";

export type PeriodKind = "day" | "week" | "month" | "custom";
export type DateStr = string; // YYYY-MM-DD (a calendar date, no zone)

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDateStr(v: string): v is DateStr {
  if (!DATE_RE.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function parts(date: DateStr): [number, number, number] {
  if (!isDateStr(date)) throw new RangeError(`Invalid date: ${date}`);
  const [y, m, d] = date.split("-").map(Number);
  return [y, m, d];
}

function fmt(y: number, m: number, d: number): DateStr {
  const t = new Date(Date.UTC(y, m - 1, d));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

export function addDays(date: DateStr, n: number): DateStr {
  const [y, m, d] = parts(date);
  return fmt(y, m, d + n);
}

export function addMonths(date: DateStr, n: number): DateStr {
  const [y, m] = parts(date);
  return fmt(y, m + n, 1);
}

/** Day of week, 0 = Sunday. */
export function weekday(date: DateStr): number {
  const [y, m, d] = parts(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function daysBetween(a: DateStr, b: DateStr): number {
  const [y1, m1, d1] = parts(a);
  const [y2, m2, d2] = parts(b);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

/** Offset of `timeZone` from UTC at `instant`, in milliseconds (positive east of Greenwich). */
export function zoneOffsetMs(instant: number, timeZone: string): number {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const p = Object.fromEntries(f.formatToParts(new Date(instant)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * The UTC instant of local midnight starting `date` in `timeZone`. Handles DST: the offset is
 * re-evaluated at the candidate instant. If midnight does not exist that day (a spring-forward gap
 * at 00:00), the first instant of the day is returned.
 */
export function zonedMidnight(date: DateStr, timeZone: string): Date {
  const [y, m, d] = parts(date);
  const wall = Date.UTC(y, m - 1, d);
  let t = wall - zoneOffsetMs(wall, timeZone);
  const second = wall - zoneOffsetMs(t, timeZone);
  if (second !== t) t = second;
  // In a gap the computed instant falls on the previous local day: move to the day's first instant.
  if (todayInZone(timeZone, new Date(t)) !== date) t += 3_600_000;
  return new Date(t);
}

/** The calendar date at `now` in `timeZone`. */
export function todayInZone(timeZone: string, now: Date = new Date()): DateStr {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(now).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

export type PeriodRange = {
  kind: PeriodKind;
  start: DateStr;      // first day (inclusive)
  end: DateStr;        // day after the last day (exclusive)
  days: number;
  from: string;        // ISO UTC instant of local midnight of `start`
  to: string;          // ISO UTC instant of local midnight of `end`
  label: string;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function short(date: DateStr): string {
  const [y, m, d] = parts(date);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

export const MAX_RANGE_DAYS = 366;

/**
 * Range for a period containing `anchor` (custom: `anchor`..`customEnd` inclusive).
 * weekStart: 0 = Sunday ... 6 = Saturday (company setting).
 */
export function periodRange(kind: PeriodKind, anchor: DateStr, timeZone: string, weekStart = 1, customEnd?: DateStr): PeriodRange {
  let start: DateStr;
  let end: DateStr;
  if (kind === "day") {
    start = anchor; end = addDays(anchor, 1);
  } else if (kind === "week") {
    const back = (weekday(anchor) - weekStart + 7) % 7;
    start = addDays(anchor, -back); end = addDays(start, 7);
  } else if (kind === "month") {
    const [y, m] = parts(anchor);
    start = fmt(y, m, 1); end = addMonths(start, 1);
  } else {
    const last = customEnd ?? anchor;
    if (daysBetween(anchor, last) < 0) throw new RangeError("The end date is before the start date");
    start = anchor; end = addDays(last, 1);
  }
  const days = daysBetween(start, end);
  if (days > MAX_RANGE_DAYS) throw new RangeError(`A range can cover at most ${MAX_RANGE_DAYS} days`);
  const lastDay = addDays(end, -1);
  const label = kind === "day" ? short(start)
    : kind === "month" ? `${MONTHS[parts(start)[1] - 1]} ${parts(start)[0]}`
    : `${short(start)} – ${short(lastDay)}`;
  return { kind, start, end, days, from: zonedMidnight(start, timeZone).toISOString(), to: zonedMidnight(end, timeZone).toISOString(), label };
}

/** Next/previous period of the same kind (custom ranges move by their own length). */
export function shiftAnchor(kind: PeriodKind, range: PeriodRange, dir: 1 | -1): { anchor: DateStr; customEnd?: DateStr } {
  if (kind === "day") return { anchor: addDays(range.start, dir) };
  if (kind === "week") return { anchor: addDays(range.start, 7 * dir) };
  if (kind === "month") return { anchor: addMonths(range.start, dir) };
  const n = range.days * dir;
  return { anchor: addDays(range.start, n), customEnd: addDays(range.end, n - 1) };
}

/** Bucket keys the API uses: "YYYY-MM-DD" (days) or "YYYY-MM-DDTHH:00" (hours, local). */
export function bucketKeys(range: Pick<PeriodRange, "start" | "end">, bucket: "hour" | "day"): string[] {
  const keys: string[] = [];
  for (let d = range.start; d < range.end; d = addDays(d, 1)) {
    if (bucket === "day") keys.push(d);
    else for (let h = 0; h < 24; h++) keys.push(`${d}T${String(h).padStart(2, "0")}:00`);
  }
  return keys;
}

export type TimelinePoint = { bucket: string; productive: number; neutral: number; unproductive: number; undefined: number; idle: number };

/** Every bucket of the range, zero where the API returned nothing (DST-shifted hours are kept). */
export function fillTimeline(points: readonly TimelinePoint[], keys: readonly string[]): TimelinePoint[] {
  const byKey = new Map(points.map((p) => [p.bucket, p]));
  const filled = keys.map((k) => byKey.get(k) ?? { bucket: k, productive: 0, neutral: 0, unproductive: 0, undefined: 0, idle: 0 });
  // Keep any point the key list did not predict (e.g. a repeated local hour on a DST change).
  for (const p of points) if (!keys.includes(p.bucket)) filled.push(p);
  return filled.sort((a, b) => a.bucket.localeCompare(b.bucket));
}

/** The 12 months up to and including `today`, to look for the latest activity in. */
export function lookbackRange(today: DateStr, timeZone: string): PeriodRange {
  return periodRange("custom", addDays(today, -364), timeZone, 1, today);
}

/** The most recent day with any recorded time, or null. */
export function latestActivityDay(points: readonly TimelinePoint[]): DateStr | null {
  let latest: DateStr | null = null;
  for (const p of points) {
    const day = p.bucket.slice(0, 10);
    if (!isDateStr(day) || !(p.productive + p.neutral + p.unproductive + p.undefined + p.idle > 0)) continue;
    if (latest === null || day > latest) latest = day;
  }
  return latest;
}

/** Percentage change; null when there is no previous value to compare with. */
export function pctChange(current: number, previous: number | null | undefined): number | null {
  if (previous === null || previous === undefined || !(previous > 0)) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** Share of a total in percent, one decimal; null when the total is zero. */
export function share(part: number, total: number): number | null {
  return total > 0 ? Math.round((part / total) * 1000) / 10 : null;
}

/** Change in percentage points between two shares; null if either is missing. */
export function pointChange(current: number | null, previous: number | null): number | null {
  return current === null || previous === null ? null : Math.round((current - previous) * 10) / 10;
}

// ------------------------------------------------------------------------------------------
// Response validation (the RPC returns jsonb; the console never trusts its shape blindly).
// ------------------------------------------------------------------------------------------
const num = z.coerce.number().finite();
const rating = z.enum(["productive", "neutral", "unproductive"]).nullable();
const kpis = z.object({
  active: num, idle: num, productive: num, neutral: num, unproductive: num, undefined: num, ai: num, people: num,
});
const ranked = z.object({
  active: num, productive: num, unproductive: num,
  previous_active: num, previous_productive: num, previous_unproductive: num,
  // Added in K5 (older servers omit them).
  neutral: num.default(0), idle: num.default(0), previous_neutral: num.default(0), previous_idle: num.default(0),
});
const top = z.object({ name: z.string(), rating, category: z.string().nullable(), active: num, previous_active: num });

export const dashboardSchema = z.object({
  range: z.object({
    from: z.string(), to: z.string(), previous_from: z.string(),
    bucket: z.enum(["hour", "day"]), timezone: z.string(), source: z.enum(["daily", "hourly"]),
  }),
  kpis: z.object({ current: kpis.nullable(), previous: kpis.nullable() }),
  timeline: z.array(z.object({ bucket: z.string(), productive: num, neutral: num, unproductive: num, undefined: num, idle: num })),
  employees: z.array(ranked.extend({
    employee_id: z.string().uuid().nullable(), name: z.string(), department_id: z.string().uuid().nullable(), unbound: z.boolean(),
  })),
  departments: z.array(ranked.extend({ department_id: z.string().uuid().nullable(), name: z.string() })),
  categories: z.array(z.object({ key: z.string(), label: z.string(), rating, active: num, previous_active: num })),
  apps: z.array(top),
  websites: z.array(top),
  attention: z.array(z.object({
    metric: z.enum(["productive_share", "unproductive_increase"]),
    employee_id: z.string().uuid().nullable(), name: z.string().nullable(), current: num, previous: num,
  })),
});
export type Dashboard = z.infer<typeof dashboardSchema>;
export type Kpis = z.infer<typeof kpis>;

export function parseDashboard(data: unknown): Dashboard {
  const r = dashboardSchema.safeParse(data);
  if (!r.success) {
    const where = r.error.issues[0]?.path.join(".") || "response";
    throw new Error(`Unexpected dashboard data (${where})`);
  }
  return r.data;
}

/** Work-related time: productive + neutral (shown as the KPI definition). */
export function workRelated(k: Kpis | null): number {
  return k ? k.productive + k.neutral : 0;
}

// ------------------------------------------------------------------------------------------
// K5: heatmap and lanes
// ------------------------------------------------------------------------------------------
export const heatmapSchema = z.object({
  timezone: z.string(),
  cells: z.array(z.object({ dow: num, hour: num, active: num, productive: num })),
  best_hour: z.object({ hour: num, share: num, active: num }).nullable(),
});
export type Heatmap = z.infer<typeof heatmapSchema>;
export const MIN_HEATMAP_SECONDS = 900;

/** 0 = not enough data (< 15 active minutes), otherwise 1-5 by productive share (<20, <40, <60, <80, >=80 %). */
export function heatLevel(active: number, productive: number): number {
  if (!(active >= MIN_HEATMAP_SECONDS)) return 0;
  const share = productive / active;
  return share >= 0.8 ? 5 : share >= 0.6 ? 4 : share >= 0.4 ? 3 : share >= 0.2 ? 2 : 1;
}

/** 7 x 24 grid (ISO weekday 1-7 rows, hour 0-23 columns) from the sparse cell list. */
export function heatGrid(cells: Heatmap["cells"]): { active: number; productive: number }[][] {
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ active: 0, productive: 0 })));
  for (const c of cells) {
    if (c.dow >= 1 && c.dow <= 7 && c.hour >= 0 && c.hour <= 23) grid[c.dow - 1][c.hour] = { active: c.active, productive: c.productive };
  }
  return grid;
}

export const laneSegmentSchema = z.object({
  s: num, e: num, state: z.enum(["active", "idle"]), app: z.string(), domain: z.string(),
  category: z.string().nullable(), rating: z.enum(["productive", "neutral", "unproductive"]).nullable(),
});
export const lanesSchema = z.object({
  day: z.string(), total: num, offset: num, limit: num,
  employees: z.array(z.object({
    employee_id: z.string(), name: z.string(), department_id: z.string().nullable(), timezone: z.string(),
    day_start: num, active: num, idle: num, segments: z.array(laneSegmentSchema),
  })),
});
export type Lanes = z.infer<typeof lanesSchema>;
export type LaneSegment = z.infer<typeof laneSegmentSchema>;

/**
 * Position of a segment inside the visible window [fromHour, toHour) of a day starting at dayStart
 * (Unix seconds), as percentages; null when the segment is outside the window.
 */
export function laneBox(seg: { s: number; e: number }, dayStart: number, fromHour: number, toHour: number): { left: number; width: number } | null {
  const w0 = dayStart + fromHour * 3600, w1 = dayStart + toHour * 3600;
  const s = Math.max(seg.s, w0), e = Math.min(seg.e, w1);
  if (e <= s || w1 <= w0) return null;
  return { left: ((s - w0) / (w1 - w0)) * 100, width: Math.max(((e - s) / (w1 - w0)) * 100, 0.15) };
}

// ---- Home dashboard: rankings by share, apps and websites together, AI breakdown -------------

export interface ShareRow { key: string; name: string; sub: string; share: number; deltaPt: number | null; active: number }
type RankedRow = Dashboard["employees"][number] | Dashboard["departments"][number];

/** Rows below this much active time are left out of share rankings: a few minutes say nothing. */
export const RANK_MIN_ACTIVE_SECONDS = 15 * 60;

/**
 * Top rows by productive or unproductive share of active time, with the change in points against
 * the previous period (null when the row had no previous active time).
 */
export function rankShares<T extends RankedRow>(
  rows: readonly T[], kind: "productive" | "unproductive", label: (r: T) => { key: string; name: string; sub: string }, limit = 5,
): ShareRow[] {
  const pct = (part: number, whole: number) => (whole > 0 ? Math.round((1000 * part) / whole) / 10 : null);
  return rows
    .filter((r) => r.active >= RANK_MIN_ACTIVE_SECONDS)
    .map((r) => {
      const now = pct(kind === "productive" ? r.productive : r.unproductive, r.active) ?? 0;
      const before = pct(kind === "productive" ? r.previous_productive : r.previous_unproductive, r.previous_active);
      return { ...label(r), share: now, deltaPt: before === null ? null : Math.round((now - before) * 10) / 10, active: r.active };
    })
    .sort((a, b) => b.share - a.share || b.active - a.active || a.name.localeCompare(b.name))
    .slice(0, Math.max(0, limit));
}

export interface UsageItem { key: string; name: string; kind: "App" | "Website"; category: string | null; rating: Dashboard["apps"][number]["rating"]; active: number; change: number | null }

/** Apps and websites together, most used first. */
export function topUsage(d: Pick<Dashboard, "apps" | "websites">, limit = 8): UsageItem[] {
  const all: UsageItem[] = [
    ...d.apps.map((x) => ({ key: `a:${x.name}`, name: x.name, kind: "App" as const, category: x.category, rating: x.rating, active: x.active, change: pctChange(x.active, x.previous_active) })),
    ...d.websites.map((x) => ({ key: `w:${x.name}`, name: x.name, kind: "Website" as const, category: x.category, rating: x.rating, active: x.active, change: pctChange(x.active, x.previous_active) })),
  ];
  return all.sort((a, b) => b.active - a.active || a.name.localeCompare(b.name)).slice(0, Math.max(0, limit));
}

export const AI_CATEGORY = "ai_platforms";

/** The AI tools behind the AI share, as a share of AI time (top 3; the rest is not listed). */
export function aiBreakdown(d: Pick<Dashboard, "apps" | "websites">, aiSeconds: number, limit = 3): { name: string; share: number }[] {
  if (!(aiSeconds > 0)) return [];
  return [...d.apps, ...d.websites]
    .filter((x) => x.category === AI_CATEGORY && x.active > 0)
    .sort((a, b) => b.active - a.active)
    .slice(0, limit)
    .map((x) => ({ name: x.name, share: Math.round((100 * Math.min(x.active, aiSeconds)) / aiSeconds) }));
}

/** Width of a bar in percent of the largest value, clamped to 0–100. */
export function barPercent(value: number, max: number): number {
  if (!(max > 0) || !(value > 0)) return 0;
  return Math.min(100, Math.round((1000 * value) / max) / 10);
}
